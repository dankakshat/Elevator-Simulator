/**
 * Pure, deterministic state machine for the 4-floor Elevator App.
 * Implements strict FIFO call servicing, 5-second control-panel wait timeout,
 * automatic return to Floor 1 when idle, request queue cap warnings,
 * and random occupant arrival tracking.
 */

export const FLOOR_COUNT = 4;
export const DEFAULT_MAX_REQUESTS = 4;
export const WAIT_FOR_PANEL_MS = 5000;
export const TRAVEL_PER_FLOOR_MS = 950;
export const DOOR_ANIMATION_MS = 400;
export const DROPOFF_PAUSE_MS = 1100;

export const ELEVATOR_STATUS = Object.freeze({
  IDLE: 'IDLE',
  MOVING_TO_CALL: 'MOVING_TO_CALL',
  DOOR_OPENING: 'DOOR_OPENING',
  WAITING_FOR_PANEL: 'WAITING_FOR_PANEL',
  DOOR_CLOSING_FOR_TRIP: 'DOOR_CLOSING_FOR_TRIP',
  MOVING_TO_DESTINATION: 'MOVING_TO_DESTINATION',
  DOOR_OPENING_DROPOFF: 'DOOR_OPENING_DROPOFF',
  DROPPING_OFF: 'DROPPING_OFF',
  DOOR_CLOSING_IDLE: 'DOOR_CLOSING_IDLE',
  RETURNING_TO_1: 'RETURNING_TO_1',
});

const VALID_DIRECTIONS_BY_FLOOR = Object.freeze({
  1: ['up'],
  2: ['up', 'down'],
  3: ['up', 'down'],
  4: ['down'],
});

const OCCUPANT_NAMES = ['Maya', 'Liam', 'Sora', 'Noah', 'Zara', 'Theo', 'Nadia', 'Leo'];

/**
 * Validates whether a floor/direction pair is permitted by the building layout.
 */
export function isValidCall(floor, direction) {
  const allowed = VALID_DIRECTIONS_BY_FLOOR[floor];
  return Array.isArray(allowed) && allowed.includes(direction);
}

/**
 * Returns all valid (floor, direction) call combinations.
 */
export function getAllValidCalls() {
  const calls = [];
  for (let floor = 1; floor <= FLOOR_COUNT; floor += 1) {
    for (const direction of VALID_DIRECTIONS_BY_FLOOR[floor]) {
      calls.push({ floor, direction });
    }
  }
  return calls;
}

export class ElevatorEngine {
  /**
   * @param {object} [options]
   * @param {number} [options.maxRequests]
   * @param {number} [options.waitForPanelMs]
   * @param {number} [options.travelPerFloorMs]
   * @param {number} [options.doorAnimationMs]
   * @param {number} [options.dropoffPauseMs]
   * @param {() => number} [options.random]
   * @param {(event: object) => void} [options.onEvent]
   */
  constructor(options = {}) {
    this.maxRequests = options.maxRequests ?? DEFAULT_MAX_REQUESTS;
    this.waitForPanelMs = options.waitForPanelMs ?? WAIT_FOR_PANEL_MS;
    this.travelPerFloorMs = options.travelPerFloorMs ?? TRAVEL_PER_FLOOR_MS;
    this.doorAnimationMs = options.doorAnimationMs ?? DOOR_ANIMATION_MS;
    this.dropoffPauseMs = options.dropoffPauseMs ?? DROPOFF_PAUSE_MS;
    this.random = options.random ?? Math.random;
    this.onEvent = options.onEvent ?? (() => {});

    this._nextId = 1;
    this.reset();
  }

  reset() {
    this.status = ELEVATOR_STATUS.IDLE;
    this.currentFloor = 1;
    this.targetFloor = null;
    this.direction = null;
    this.doorOpenProgress = 0; // 0 = closed, 1 = open
    this.activeCall = null;
    this.cabinDestination = null;
    this.callQueue = [];
    this.waitRemainingMs = 0;
    this.phaseTimerMs = 0;
    this.occupantsWaiting = [];
    this.occupantInCabin = null;
    this.lastWarning = null;
    this.stats = {
      callsQueued: 0,
      callsServed: 0,
      tripsCompleted: 0,
      waitTimeouts: 0,
      rejectedWarnings: 0,
    };
    this._lastStepFloor = 1;
  }

  /**
   * Total active (en-route) + queued hall call requests.
   * Matches the number of currently illuminated floor call buttons.
   */
  getTotalActiveCallCount() {
    const enRoute =
      this.status === ELEVATOR_STATUS.MOVING_TO_CALL && this.activeCall ? 1 : 0;
    return enRoute + this.callQueue.length;
  }

  /**
   * Updates maximum allowed pending/active hall call requests.
   */
  setMaxRequests(limit) {
    const parsed = Number(limit);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 6) {
      this.maxRequests = parsed;
    }
  }

  /**
   * Checks whether a hall button (floor, direction) is currently active or queued.
   */
  isCallPending(floor, direction) {
    if (
      this.activeCall &&
      this.activeCall.floor === floor &&
      this.activeCall.direction === direction &&
      this.status === ELEVATOR_STATUS.MOVING_TO_CALL
    ) {
      return true;
    }
    return this.callQueue.some(
      (req) => req.floor === floor && req.direction === direction
    );
  }

  /**
   * Queues a floor call (Up or Down) using strict FIFO ordering.
   * Returns { accepted: boolean, reason: string, request?: object }.
   */
  requestFloorCall(floor, direction) {
    if (!isValidCall(floor, direction)) {
      return { accepted: false, reason: 'invalid_call' };
    }

    if (this.isCallPending(floor, direction)) {
      this._emit('call_duplicate', { floor, direction });
      return { accepted: false, reason: 'duplicate' };
    }

    if (this.getTotalActiveCallCount() >= this.maxRequests) {
      this.stats.rejectedWarnings += 1;
      this.lastWarning = {
        message: `Queue full (${this.getTotalActiveCallCount()}/${this.maxRequests}). Wait for elevator to serve a request.`,
        floor,
        direction,
        id: this._nextId++,
      };
      this._emit('queue_overflow', {
        floor,
        direction,
        maxRequests: this.maxRequests,
        currentCount: this.getTotalActiveCallCount(),
      });
      return { accepted: false, reason: 'max_requests_exceeded' };
    }

    const request = {
      id: this._nextId++,
      floor,
      direction,
    };

    this.callQueue.push(request);
    this.stats.callsQueued += 1;
    this._markWaitingOccupantCalled(floor, direction);
    this._emit('call_queued', { request, queueLength: this.callQueue.length });

    // If elevator is currently idle or returning to floor 1, immediately service FIFO queue.
    if (
      this.status === ELEVATOR_STATUS.IDLE ||
      this.status === ELEVATOR_STATUS.RETURNING_TO_1
    ) {
      this._dispatchNextCall();
    }

    return { accepted: true, reason: 'queued', request };
  }

  /**
   * Handles a floor selection from the inside elevator control panel.
   * Returns { accepted: boolean, reason: string, targetFloor?: number }.
   */
  selectCabinFloor(targetFloor) {
    if (!Number.isInteger(targetFloor) || targetFloor < 1 || targetFloor > FLOOR_COUNT) {
      return { accepted: false, reason: 'invalid_floor' };
    }

    const canSelectNow =
      this.status === ELEVATOR_STATUS.WAITING_FOR_PANEL ||
      this.status === ELEVATOR_STATUS.DOOR_OPENING ||
      this.status === ELEVATOR_STATUS.IDLE ||
      this.status === ELEVATOR_STATUS.RETURNING_TO_1 ||
      this.status === ELEVATOR_STATUS.DROPPING_OFF ||
      this.status === ELEVATOR_STATUS.DOOR_OPENING_DROPOFF;

    if (!canSelectNow) {
      this._emit('panel_busy', { targetFloor, status: this.status });
      return { accepted: false, reason: 'elevator_busy' };
    }

    const roundedCurrent = Math.round(this.currentFloor);

    // If already stopped at the selected floor, complete/refresh stop and proceed cleanly.
    if (
      Math.abs(this.currentFloor - targetFloor) < 0.001 &&
      this.status !== ELEVATOR_STATUS.RETURNING_TO_1
    ) {
      this.waitRemainingMs = 0;
      this.activeCall = null;
      this.cabinDestination = null;
      this.occupantInCabin = null;
      this._emit('arrive', { floor: targetFloor, reason: 'same_floor_panel' });

      if (this.doorOpenProgress > 0) {
        this.status = ELEVATOR_STATUS.DROPPING_OFF;
        this.phaseTimerMs = Math.min(this.dropoffPauseMs, 600);
      } else {
        this.status = ELEVATOR_STATUS.DOOR_OPENING_DROPOFF;
      }
      return { accepted: true, reason: 'same_floor', targetFloor };
    }

    this.waitRemainingMs = 0;
    this.activeCall = null;
    this.cabinDestination = targetFloor;
    this.targetFloor = targetFloor;
    this.direction = targetFloor > this.currentFloor ? 'up' : 'down';

    this._emit('panel_selected', {
      targetFloor,
      fromFloor: roundedCurrent,
      direction: this.direction,
    });

    if (this.doorOpenProgress > 0) {
      this.status = ELEVATOR_STATUS.DOOR_CLOSING_FOR_TRIP;
    } else {
      this.status = ELEVATOR_STATUS.MOVING_TO_DESTINATION;
    }

    return { accepted: true, reason: 'traveling', targetFloor };
  }

  /**
   * Spawns a new occupant on a random (or specified) floor with a matching valid direction
   * and logical destination floor.
   */
  spawnOccupant(explicitFloor = null, explicitDirection = null) {
    const allCalls = getAllValidCalls();
    let candidateCalls = allCalls.filter(
      ({ floor, direction }) =>
        !this.occupantsWaiting.some(
          (occ) => occ.floor === floor && occ.direction === direction
        )
    );

    if (candidateCalls.length === 0) {
      return null;
    }

    let chosen;
    if (explicitFloor !== null && explicitDirection !== null && isValidCall(explicitFloor, explicitDirection)) {
      chosen = { floor: explicitFloor, direction: explicitDirection };
    } else {
      const idx = Math.floor(this.random() * candidateCalls.length);
      chosen = candidateCalls[Math.min(idx, candidateCalls.length - 1)];
    }

    const possibleDestinations = [];
    if (chosen.direction === 'up') {
      for (let f = chosen.floor + 1; f <= FLOOR_COUNT; f += 1) {
        possibleDestinations.push(f);
      }
    } else {
      for (let f = 1; f < chosen.floor; f += 1) {
        possibleDestinations.push(f);
      }
    }

    const destIdx = Math.floor(this.random() * possibleDestinations.length);
    const desiredFloor = possibleDestinations[Math.min(destIdx, possibleDestinations.length - 1)];
    const name = OCCUPANT_NAMES[(this._nextId - 1) % OCCUPANT_NAMES.length];

    const occupant = {
      id: this._nextId++,
      name,
      floor: chosen.floor,
      direction: chosen.direction,
      desiredFloor,
      called: this.isCallPending(chosen.floor, chosen.direction),
    };

    this.occupantsWaiting.push(occupant);
    this._emit('occupant_arrived', { occupant });
    return occupant;
  }

  /**
   * Advances simulation state by deltaMs milliseconds.
   */
  tick(deltaMs) {
    if (deltaMs <= 0) return;

    let remaining = deltaMs;
    let safety = 0;

    // Sub-step so exact phase transitions preserve leftover milliseconds cleanly in tests & runtime.
    while (remaining > 0 && safety < 32) {
      safety += 1;
      const step = this._advanceSinglePhase(remaining);
      remaining -= step;
    }
  }

  _advanceSinglePhase(dt) {
    switch (this.status) {
      case ELEVATOR_STATUS.IDLE: {
        if (this.callQueue.length > 0) {
          this._dispatchNextCall();
          return 0;
        }
        return dt;
      }

      case ELEVATOR_STATUS.MOVING_TO_CALL: {
        const { consumed, arrived } = this._moveToward(this.targetFloor, dt);
        if (arrived) {
          const arrivedFloor = this.targetFloor;
          this.stats.callsServed += 1;
          this.direction = null;
          this._boardOccupantAt(arrivedFloor, this.activeCall?.direction);
          this.status = ELEVATOR_STATUS.DOOR_OPENING;
          this._emit('arrive', { floor: arrivedFloor, reason: 'call_arrived', call: this.activeCall });
        }
        return consumed;
      }

      case ELEVATOR_STATUS.DOOR_OPENING: {
        const { consumed, done } = this._animateDoor(1, dt);
        if (done) {
          this.status = ELEVATOR_STATUS.WAITING_FOR_PANEL;
          this.waitRemainingMs = this.waitForPanelMs;
          this._emit('wait_started', {
            floor: Math.round(this.currentFloor),
            durationMs: this.waitForPanelMs,
          });
        }
        return consumed;
      }

      case ELEVATOR_STATUS.WAITING_FOR_PANEL: {
        const consumed = Math.min(dt, this.waitRemainingMs);
        this.waitRemainingMs = Math.max(0, this.waitRemainingMs - consumed);
        if (this.waitRemainingMs === 0) {
          this.stats.waitTimeouts += 1;
          const floor = Math.round(this.currentFloor);
          const timedOutRider = this.occupantInCabin;
          this.occupantInCabin = null;
          this.activeCall = null;
          this.status = ELEVATOR_STATUS.DOOR_CLOSING_IDLE;
          this._emit('wait_timeout', { floor, timedOutRider });
        }
        return consumed;
      }

      case ELEVATOR_STATUS.DOOR_CLOSING_FOR_TRIP: {
        const { consumed, done } = this._animateDoor(0, dt);
        if (done) {
          this.status = ELEVATOR_STATUS.MOVING_TO_DESTINATION;
        }
        return consumed;
      }

      case ELEVATOR_STATUS.MOVING_TO_DESTINATION: {
        const { consumed, arrived } = this._moveToward(this.targetFloor, dt);
        if (arrived) {
          const arrivedFloor = this.targetFloor;
          this.stats.tripsCompleted += 1;
          this.direction = null;
          const disembarked = this.occupantInCabin;
          this.occupantInCabin = null;
          this.cabinDestination = null;
          this.status = ELEVATOR_STATUS.DOOR_OPENING_DROPOFF;
          if (disembarked) {
            this._emit('occupant_exited', { floor: arrivedFloor, occupant: disembarked });
          }
          this._emit('arrive', {
            floor: arrivedFloor,
            reason: 'destination_arrived',
            occupant: disembarked,
          });
        }
        return consumed;
      }

      case ELEVATOR_STATUS.DOOR_OPENING_DROPOFF: {
        const { consumed, done } = this._animateDoor(1, dt);
        if (done) {
          this.status = ELEVATOR_STATUS.DROPPING_OFF;
          this.phaseTimerMs = this.dropoffPauseMs;
        }
        return consumed;
      }

      case ELEVATOR_STATUS.DROPPING_OFF: {
        const consumed = Math.min(dt, this.phaseTimerMs);
        this.phaseTimerMs = Math.max(0, this.phaseTimerMs - consumed);
        if (this.phaseTimerMs === 0) {
          this.status = ELEVATOR_STATUS.DOOR_CLOSING_IDLE;
        }
        return consumed;
      }

      case ELEVATOR_STATUS.DOOR_CLOSING_IDLE: {
        const { consumed, done } = this._animateDoor(0, dt);
        if (done) {
          this._proceedAfterDoorClosed();
        }
        return consumed;
      }

      case ELEVATOR_STATUS.RETURNING_TO_1: {
        const { consumed, arrived } = this._moveToward(1, dt);
        if (arrived) {
          this.targetFloor = null;
          this.direction = null;
          this.status = ELEVATOR_STATUS.IDLE;
          this._emit('returned_home', { floor: 1 });
        }
        return consumed;
      }

      default:
        return dt;
    }
  }

  _dispatchNextCall() {
    if (this.callQueue.length === 0) {
      return false;
    }

    const next = this.callQueue.shift();
    this.activeCall = next;
    this.targetFloor = next.floor;

    if (Math.abs(this.currentFloor - next.floor) < 0.001) {
      this.currentFloor = next.floor;
      this.direction = null;
      this.stats.callsServed += 1;
      this._boardOccupantAt(next.floor, next.direction);
      this.status = ELEVATOR_STATUS.DOOR_OPENING;
      this._emit('arrive', { floor: next.floor, reason: 'call_arrived', call: next });
      return true;
    }

    this.direction = next.floor > this.currentFloor ? 'up' : 'down';
    this.status = ELEVATOR_STATUS.MOVING_TO_CALL;
    this._emit('call_dispatched', { request: next, fromFloor: Math.round(this.currentFloor) });
    return true;
  }

  _proceedAfterDoorClosed() {
    if (this.callQueue.length > 0) {
      this._dispatchNextCall();
      return;
    }

    if (Math.abs(this.currentFloor - 1) >= 0.001) {
      this.targetFloor = 1;
      this.direction = 'down';
      this.status = ELEVATOR_STATUS.RETURNING_TO_1;
      this._emit('returning_home', { fromFloor: Math.round(this.currentFloor) });
      return;
    }

    this.currentFloor = 1;
    this.targetFloor = null;
    this.direction = null;
    this.status = ELEVATOR_STATUS.IDLE;
  }

  _moveToward(destinationFloor, dt) {
    const distance = destinationFloor - this.currentFloor;
    if (Math.abs(distance) < 0.0001) {
      this.currentFloor = destinationFloor;
      return { consumed: 0, arrived: true };
    }

    const speedFloorsPerMs = 1 / this.travelPerFloorMs;
    const maxMove = speedFloorsPerMs * dt;
    const sign = Math.sign(distance);
    this.direction = sign > 0 ? 'up' : 'down';

    if (maxMove >= Math.abs(distance)) {
      const consumed = Math.abs(distance) / speedFloorsPerMs;
      this.currentFloor = destinationFloor;
      this._checkPassingFloor(destinationFloor);
      return { consumed, arrived: true };
    }

    this.currentFloor += sign * maxMove;
    const rounded = Math.round(this.currentFloor);
    this._checkPassingFloor(rounded);
    return { consumed: dt, arrived: false };
  }

  _checkPassingFloor(roundedFloor) {
    if (roundedFloor !== this._lastStepFloor) {
      this._lastStepFloor = roundedFloor;
      this._emit('floor_passed', { floor: roundedFloor });
    }
  }

  _animateDoor(targetOpen, dt) {
    const diff = targetOpen - this.doorOpenProgress;
    if (Math.abs(diff) < 0.0001) {
      this.doorOpenProgress = targetOpen;
      return { consumed: 0, done: true };
    }

    const ratePerMs = 1 / this.doorAnimationMs;
    const step = ratePerMs * dt;
    if (step >= Math.abs(diff)) {
      const consumed = Math.abs(diff) / ratePerMs;
      this.doorOpenProgress = targetOpen;
      return { consumed, done: true };
    }

    this.doorOpenProgress += Math.sign(diff) * step;
    return { consumed: dt, done: false };
  }

  _markWaitingOccupantCalled(floor, direction) {
    for (const occupant of this.occupantsWaiting) {
      if (occupant.floor === floor && occupant.direction === direction) {
        occupant.called = true;
      }
    }
  }

  _boardOccupantAt(floor, direction) {
    const idx = this.occupantsWaiting.findIndex(
      (occ) => occ.floor === floor && (!direction || occ.direction === direction)
    );
    if (idx !== -1) {
      const [boarded] = this.occupantsWaiting.splice(idx, 1);
      this.occupantInCabin = boarded;
      this._emit('occupant_boarded', { occupant: boarded });
    }
  }

  _emit(type, payload) {
    this.onEvent({ type, ...payload });
  }

  getSnapshot() {
    return {
      status: this.status,
      currentFloor: this.currentFloor,
      displayFloor: Math.round(this.currentFloor),
      targetFloor: this.targetFloor,
      direction: this.direction,
      doorOpenProgress: this.doorOpenProgress,
      activeCall: this.activeCall ? { ...this.activeCall } : null,
      cabinDestination: this.cabinDestination,
      callQueue: this.callQueue.map((c) => ({ ...c })),
      waitRemainingMs: this.waitRemainingMs,
      waitForPanelMs: this.waitForPanelMs,
      maxRequests: this.maxRequests,
      totalActiveCalls: this.getTotalActiveCallCount(),
      occupantsWaiting: this.occupantsWaiting.map((o) => ({ ...o })),
      occupantInCabin: this.occupantInCabin ? { ...this.occupantInCabin } : null,
      stats: { ...this.stats },
    };
  }
}
