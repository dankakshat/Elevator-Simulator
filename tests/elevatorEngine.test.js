import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ElevatorEngine,
  ELEVATOR_STATUS,
  isValidCall,
  WAIT_FOR_PANEL_MS,
  TRAVEL_PER_FLOOR_MS,
  DOOR_ANIMATION_MS,
  DROPOFF_PAUSE_MS,
} from '../src/elevatorEngine.js';

function createTestEngine(overrides = {}) {
  const events = [];
  const engine = new ElevatorEngine({
    onEvent: (ev) => events.push(ev),
    ...overrides,
  });
  return { engine, events };
}

test('validates building floor call directions accurately', () => {
  assert.equal(isValidCall(1, 'up'), true);
  assert.equal(isValidCall(1, 'down'), false);
  assert.equal(isValidCall(2, 'up'), true);
  assert.equal(isValidCall(2, 'down'), true);
  assert.equal(isValidCall(3, 'up'), true);
  assert.equal(isValidCall(3, 'down'), true);
  assert.equal(isValidCall(4, 'up'), false);
  assert.equal(isValidCall(4, 'down'), true);
  assert.equal(isValidCall(5, 'down'), false);
});

test('services floor calls strictly in FIFO order', () => {
  const { engine, events } = createTestEngine();

  // Queue 4-down, then 2-up, then 3-down while elevator starts at floor 1.
  assert.equal(engine.requestFloorCall(4, 'down').accepted, true);
  assert.equal(engine.requestFloorCall(2, 'up').accepted, true);
  assert.equal(engine.requestFloorCall(3, 'down').accepted, true);

  assert.equal(engine.status, ELEVATOR_STATUS.MOVING_TO_CALL);
  assert.equal(engine.activeCall.floor, 4);
  assert.deepEqual(
    engine.callQueue.map((c) => `${c.floor}-${c.direction}`),
    ['2-up', '3-down']
  );

  // Move 3 floors (1 -> 4) + door open
  engine.tick(3 * TRAVEL_PER_FLOOR_MS + DOOR_ANIMATION_MS);
  assert.equal(Math.round(engine.currentFloor), 4);
  assert.equal(engine.status, ELEVATOR_STATUS.WAITING_FOR_PANEL);

  // Wait full 5s with no panel input -> closes door -> dispatches 2-up (NOT 3-down!)
  engine.tick(WAIT_FOR_PANEL_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.status, ELEVATOR_STATUS.MOVING_TO_CALL);
  assert.equal(engine.activeCall.floor, 2);
  assert.equal(engine.activeCall.direction, 'up');

  // Move 2 floors (4 -> 2) + door open -> wait 5s -> door close -> dispatches 3-down
  engine.tick(2 * TRAVEL_PER_FLOOR_MS + DOOR_ANIMATION_MS);
  assert.equal(Math.round(engine.currentFloor), 2);
  assert.equal(engine.status, ELEVATOR_STATUS.WAITING_FOR_PANEL);

  engine.tick(WAIT_FOR_PANEL_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.status, ELEVATOR_STATUS.MOVING_TO_CALL);
  assert.equal(engine.activeCall.floor, 3);

  // Move 1 floor (2 -> 3)
  engine.tick(1 * TRAVEL_PER_FLOOR_MS + DOOR_ANIMATION_MS);
  assert.equal(Math.round(engine.currentFloor), 3);

  const arrivedFloors = events
    .filter((e) => e.type === 'arrive')
    .map((e) => e.floor);
  assert.deepEqual(arrivedFloors, [4, 2, 3]);
});

test('cancels 5-second wait when control panel floor is selected and travels there', () => {
  const { engine, events } = createTestEngine();

  engine.requestFloorCall(3, 'up');
  engine.tick(2 * TRAVEL_PER_FLOOR_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.status, ELEVATOR_STATUS.WAITING_FOR_PANEL);
  assert.equal(engine.waitRemainingMs, WAIT_FOR_PANEL_MS);

  // Advance 1.5s into the 5-second pause, then select Floor 4 on control panel
  engine.tick(1500);
  assert.equal(engine.waitRemainingMs, 3500);

  const panelRes = engine.selectCabinFloor(4);
  assert.equal(panelRes.accepted, true);
  assert.equal(engine.status, ELEVATOR_STATUS.DOOR_CLOSING_FOR_TRIP);

  // Close doors + travel 1 floor (3 -> 4)
  engine.tick(DOOR_ANIMATION_MS + TRAVEL_PER_FLOOR_MS);
  assert.equal(Math.round(engine.currentFloor), 4);
  assert.equal(engine.status, ELEVATOR_STATUS.DOOR_OPENING_DROPOFF);

  const arrivedEvents = events.filter((e) => e.type === 'arrive');
  assert.equal(arrivedEvents.length, 2);
  assert.equal(arrivedEvents[1].floor, 4);
  assert.equal(arrivedEvents[1].reason, 'destination_arrived');
});

test('returns automatically to Floor 1 when there are no remaining requests', () => {
  const { engine } = createTestEngine();

  engine.requestFloorCall(3, 'down');
  engine.tick(2 * TRAVEL_PER_FLOOR_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.status, ELEVATOR_STATUS.WAITING_FOR_PANEL);

  // Wait 5s timeout -> close door -> no queued requests -> returning to Floor 1
  engine.tick(WAIT_FOR_PANEL_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.status, ELEVATOR_STATUS.RETURNING_TO_1);

  // Travel 2 floors down back to Floor 1
  engine.tick(2 * TRAVEL_PER_FLOOR_MS);
  assert.equal(engine.currentFloor, 1);
  assert.equal(engine.status, ELEVATOR_STATUS.IDLE);
});

test('interrupts return to Floor 1 if a new call request arrives', () => {
  const { engine } = createTestEngine();

  engine.requestFloorCall(4, 'down');
  engine.tick(3 * TRAVEL_PER_FLOOR_MS + DOOR_ANIMATION_MS + WAIT_FOR_PANEL_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.status, ELEVATOR_STATUS.RETURNING_TO_1);

  // Advance halfway down (4 -> ~3) then call floor 4 again
  engine.tick(TRAVEL_PER_FLOOR_MS);
  assert.ok(engine.currentFloor < 4 && engine.currentFloor > 1);

  const res = engine.requestFloorCall(4, 'down');
  assert.equal(res.accepted, true);
  assert.equal(engine.status, ELEVATOR_STATUS.MOVING_TO_CALL);
  assert.equal(engine.direction, 'up');
  assert.equal(engine.targetFloor, 4);
});

test('enforces max request limit and emits queue_overflow warning', () => {
  const { engine, events } = createTestEngine({ maxRequests: 4 });

  assert.equal(engine.requestFloorCall(4, 'down').accepted, true);
  assert.equal(engine.requestFloorCall(3, 'up').accepted, true);
  assert.equal(engine.requestFloorCall(3, 'down').accepted, true);
  assert.equal(engine.requestFloorCall(2, 'up').accepted, true);

  // 5th distinct call exceeds maxRequests (4)
  const fifth = engine.requestFloorCall(2, 'down');
  assert.equal(fifth.accepted, false);
  assert.equal(fifth.reason, 'max_requests_exceeded');
  assert.equal(engine.stats.rejectedWarnings, 1);

  const overflowEvents = events.filter((e) => e.type === 'queue_overflow');
  assert.equal(overflowEvents.length, 1);
  assert.equal(overflowEvents[0].maxRequests, 4);
});

test('spawns occupant with valid floor/direction and boards/exits correctly', () => {
  const { engine, events } = createTestEngine({ random: () => 0.4 });

  const occ = engine.spawnOccupant(2, 'up');
  assert.ok(occ);
  assert.equal(occ.floor, 2);
  assert.equal(occ.direction, 'up');
  assert.ok(occ.desiredFloor > 2 && occ.desiredFloor <= 4);

  // User clicks Floor 2 UP button for occupant
  engine.requestFloorCall(2, 'up');
  assert.equal(engine.occupantsWaiting[0].called, true);

  // Elevator travels 1 -> 2 and opens doors -> occupant boards cabin
  engine.tick(TRAVEL_PER_FLOOR_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.occupantsWaiting.length, 0);
  assert.equal(engine.occupantInCabin.id, occ.id);

  // User clicks occupant's desired floor on control panel
  engine.selectCabinFloor(occ.desiredFloor);
  const floorsToMove = Math.abs(occ.desiredFloor - 2);
  engine.tick(DOOR_ANIMATION_MS + floorsToMove * TRAVEL_PER_FLOOR_MS);

  assert.equal(engine.occupantInCabin, null);
  const exited = events.filter((e) => e.type === 'occupant_exited');
  assert.equal(exited.length, 1);
  assert.equal(exited[0].floor, occ.desiredFloor);

  // Dropoff pause + close -> return to 1
  engine.tick(DOOR_ANIMATION_MS + DROPOFF_PAUSE_MS + DOOR_ANIMATION_MS);
  assert.equal(engine.status, ELEVATOR_STATUS.RETURNING_TO_1);
});
