import {
  ElevatorEngine,
  ELEVATOR_STATUS,
  FLOOR_COUNT,
} from './elevatorEngine.js';
import { SoundEffects } from './audio.js';

const FLOOR_HEIGHT_PX = 124;
const CAR_TOP_MARGIN_PX = 10;
const COAT_PALETTE = ['#38bdf8', '#f59e0b', '#10b981', '#a78bfa', '#fb7185', '#2dd4bf'];

const FLOOR_LABELS = {
  1: '1F Lobby',
  2: '2F Lounge',
  3: '3F Studio',
  4: '4F Penthouse',
};

const sound = new SoundEffects();
const eventLogs = [];
const departedBadges = new Map(); // floor -> { text, expiresAt }
const prevLaneKeys = new Map();
let prevRiderKey = '';
let prevQueueKey = '';

let autoSpawnEnabled = true;
let spawnIntervalMs = 6000;
let spawnCountdownMs = 6000;
let warningHideTimeout = null;
let chimeHideTimeout = null;

// DOM References
const buildingFloorsEl = document.getElementById('building-floors');
const controlPanelButtonsEl = document.getElementById('control-panel-buttons');
const elevatorCarEl = document.getElementById('elevator-car');
const hoistCableEl = document.getElementById('hoist-cable');
const counterweightEl = document.getElementById('counterweight');
const sheaveWheelEl = document.getElementById('sheave-wheel');
const carDoorLeftEl = document.getElementById('car-door-left');
const carDoorRightEl = document.getElementById('car-door-right');
const carMiniFloorEl = document.getElementById('car-mini-floor');
const carMiniDirEl = document.getElementById('car-mini-dir');
const cabinRiderSlotEl = document.getElementById('cabin-rider-slot');
const arrivalPulseEl = document.getElementById('arrival-pulse');

const panelFloorNumEl = document.getElementById('panel-floor-num');
const panelDirArrowEl = document.getElementById('panel-dir-arrow');
const panelStatusBadgeEl = document.getElementById('panel-status-badge');
const panelStatusDetailEl = document.getElementById('panel-status-detail');
const waitTimerBoxEl = document.getElementById('wait-timer-box');
const waitSecondsLabelEl = document.getElementById('wait-seconds-label');
const waitProgressFillEl = document.getElementById('wait-progress-fill');
const riderPromptEl = document.getElementById('rider-prompt');

const queueCardEl = document.getElementById('queue-card');
const queueCountBadgeEl = document.getElementById('queue-count-badge');
const maxRequestsSelectEl = document.getElementById('max-requests-select');
const queueWarningBannerEl = document.getElementById('queue-warning-banner');
const queueWarningTextEl = document.getElementById('queue-warning-text');
const fifoQueueListEl = document.getElementById('fifo-queue-list');

const autoOccupantToggleEl = document.getElementById('auto-occupant-toggle');
const autoOccupantStateEl = document.getElementById('auto-occupant-state');
const occupantIntervalSliderEl = document.getElementById('occupant-interval-slider');
const occupantIntervalInputEl = document.getElementById('occupant-interval-input');
const nextOccupantTextEl = document.getElementById('next-occupant-text');
const nextOccupantFillEl = document.getElementById('next-occupant-fill');

const chimeIndicatorEl = document.getElementById('chime-indicator');
const chimeLabelEl = document.getElementById('chime-label');
const toggleSoundBtnEl = document.getElementById('toggle-sound-btn');
const soundIconEl = document.getElementById('sound-icon');
const soundTextEl = document.getElementById('sound-text');
const spawnNowBtnEl = document.getElementById('spawn-now-btn');
const resetSimBtnEl = document.getElementById('reset-sim-btn');
const eventLogListEl = document.getElementById('event-log-list');
const statTripsEl = document.getElementById('stat-trips');
const statCallsEl = document.getElementById('stat-calls');

const callButtons = Array.from(buildingFloorsEl.querySelectorAll('button[data-floor][data-direction]'));
const panelButtons = Array.from(controlPanelButtonsEl.querySelectorAll('button[data-target-floor]'));
const floorRows = new Map(
  Array.from(buildingFloorsEl.querySelectorAll('.floor-row')).map((el) => [
    Number(el.dataset.floorRow),
    el,
  ])
);

const engine = new ElevatorEngine({
  onEvent: handleEngineEvent,
});

function addLog(message, tone = 'normal') {
  const now = new Date();
  const timeStr = now.toTimeString().slice(0, 8);
  eventLogs.unshift({ message, tone, timeStr });
  if (eventLogs.length > 20) {
    eventLogs.length = 20;
  }
  renderEventLog();
}

function showChimeBadge(label, mode = 'ringing') {
  chimeLabelEl.textContent = label;
  chimeIndicatorEl.classList.remove('ringing', 'warning');
  chimeIndicatorEl.classList.add(mode);

  clearTimeout(chimeHideTimeout);
  chimeHideTimeout = setTimeout(() => {
    chimeIndicatorEl.classList.remove('ringing', 'warning');
    chimeLabelEl.textContent = sound.isMuted() ? 'Audio Muted' : 'Audio Ready';
  }, 1800);
}

function showQueueWarning(message) {
  queueWarningTextEl.textContent = message;
  queueWarningBannerEl.classList.remove('hidden');
  queueCardEl.classList.remove('shake');
  // Force reflow so rapid warnings replay the shake cleanly
  void queueCardEl.offsetWidth;
  queueCardEl.classList.add('shake');

  clearTimeout(warningHideTimeout);
  warningHideTimeout = setTimeout(() => {
    queueWarningBannerEl.classList.add('hidden');
  }, 3200);
}

function handleEngineEvent(event) {
  switch (event.type) {
    case 'arrive': {
      sound.playArrivalChime();
      arrivalPulseEl.classList.remove('ring');
      void arrivalPulseEl.offsetWidth;
      arrivalPulseEl.classList.add('ring');
      showChimeBadge(`Ding! Arrived ${event.floor}F`, 'ringing');
      addLog(`Arrived at ${FLOOR_LABELS[event.floor]} (Chime)`, 'ok');
      break;
    }

    case 'queue_overflow': {
      sound.playWarningBeep();
      const msg = `Max ${event.maxRequests} requests exceeded! Rejected ${event.floor}F ${event.direction.toUpperCase()}.`;
      showQueueWarning(msg);
      showChimeBadge('Warning: Queue Full!', 'warning');
      addLog(`[Warning] ${msg}`, 'warn');
      break;
    }

    case 'wait_started': {
      addLog(`Doors open at ${event.floor}F — 5.0s panel window`);
      break;
    }

    case 'wait_timeout': {
      addLog(`5s timeout at ${event.floor}F — moving on`, 'normal');
      break;
    }

    case 'returning_home': {
      addLog(`No pending calls — returning to 1F Lobby`);
      break;
    }

    case 'returned_home': {
      addLog(`Elevator parked at 1F Lobby`, 'ok');
      break;
    }

    case 'occupant_arrived': {
      sound.playOccupantArrive();
      const { occupant } = event;
      addLog(
        `${occupant.name} arrived on ${occupant.floor}F (${occupant.direction.toUpperCase()} to ${occupant.desiredFloor}F)`
      );
      break;
    }

    case 'occupant_exited': {
      const { floor, occupant } = event;
      departedBadges.set(floor, {
        text: `${occupant.name} arrived!`,
        expiresAt: performance.now() + 2000,
      });
      addLog(`${occupant.name} exited at ${floor}F`, 'ok');
      break;
    }

    default:
      break;
  }
}

/**
 * CONSTRAINT 1:
 * Single delegated event handler for ALL floor Up/Down call buttons.
 */
function handleFloorCallClick(event) {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest('button[data-floor][data-direction]');
  if (!button || !buildingFloorsEl.contains(button)) return;

  const floor = Number(button.dataset.floor);
  const direction = button.dataset.direction;
  const result = engine.requestFloorCall(floor, direction);

  if (result.accepted) {
    sound.playButtonClick(direction === 'up' ? 840 : 690);
    addLog(`[FloorHandler] ${floor}F ${direction === 'up' ? '▲' : '▼'} queued`);
  } else if (result.reason === 'duplicate') {
    sound.playButtonClick(540);
    addLog(`[FloorHandler] ${floor}F ${direction.toUpperCase()} already queued`);
  }

  render();
}

/**
 * CONSTRAINT 2:
 * Single delegated event handler for ALL elevator control panel floor buttons.
 */
function handleControlPanelClick(event) {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest('button[data-target-floor]');
  if (!button || !controlPanelButtonsEl.contains(button)) return;

  const targetFloor = Number(button.dataset.targetFloor);
  const result = engine.selectCabinFloor(targetFloor);

  if (result.accepted) {
    sound.playButtonClick(920);
    addLog(`[PanelHandler] Selected ${FLOOR_LABELS[targetFloor]}`, 'ok');
  } else if (result.reason === 'elevator_busy') {
    addLog(`[PanelHandler] Busy — wait for elevator to arrive at call floor`, 'warn');
  }

  render();
}

// Register the TWO required single delegated listeners
buildingFloorsEl.addEventListener('click', handleFloorCallClick);
controlPanelButtonsEl.addEventListener('click', handleControlPanelClick);

// Auxiliary UI controls
toggleSoundBtnEl.addEventListener('click', () => {
  const nextMuted = !sound.isMuted();
  sound.setMuted(nextMuted);
  toggleSoundBtnEl.setAttribute('aria-pressed', String(nextMuted));
  soundIconEl.textContent = nextMuted ? '🔇' : '🔊';
  soundTextEl.textContent = nextMuted ? 'Muted' : 'Sound ON';
  chimeLabelEl.textContent = nextMuted ? 'Audio Muted' : 'Audio Ready';
});

spawnNowBtnEl.addEventListener('click', () => {
  const occ = engine.spawnOccupant();
  if (!occ) {
    addLog('All 6 floor call slots currently have waiting occupants', 'warn');
  }
  render();
});

resetSimBtnEl.addEventListener('click', () => {
  engine.reset();
  departedBadges.clear();
  eventLogs.length = 0;
  queueWarningBannerEl.classList.add('hidden');
  spawnCountdownMs = spawnIntervalMs;
  addLog('Simulation reset to 1F Lobby');
  render();
});

maxRequestsSelectEl.addEventListener('change', (e) => {
  engine.setMaxRequests(Number(e.target.value));
  addLog(`Max request limit set to ${engine.maxRequests}`);
  render();
});

autoOccupantToggleEl.addEventListener('change', (e) => {
  autoSpawnEnabled = e.target.checked;
  autoOccupantStateEl.textContent = autoSpawnEnabled ? 'ON' : 'OFF';
  if (autoSpawnEnabled) {
    spawnCountdownMs = spawnIntervalMs;
  }
  renderOccupantTimer();
});

function updateSpawnIntervalSeconds(rawSec) {
  const clamped = Math.min(60, Math.max(2, Math.round(Number(rawSec) || 6)));
  spawnIntervalMs = clamped * 1000;
  spawnCountdownMs = Math.min(spawnCountdownMs, spawnIntervalMs);
  occupantIntervalSliderEl.value = String(Math.min(20, clamped));
  occupantIntervalInputEl.value = String(clamped);
  renderOccupantTimer();
}

occupantIntervalSliderEl.addEventListener('input', (e) => {
  updateSpawnIntervalSeconds(e.target.value);
});

occupantIntervalInputEl.addEventListener('change', (e) => {
  updateSpawnIntervalSeconds(e.target.value);
});

function renderEventLog() {
  eventLogListEl.innerHTML = '';
  for (const item of eventLogs.slice(0, 8)) {
    const li = document.createElement('li');
    if (item.tone !== 'normal') {
      li.classList.add(item.tone);
    }
    const textSpan = document.createElement('span');
    textSpan.textContent = item.message;
    const timeSpan = document.createElement('span');
    timeSpan.className = 'event-time';
    timeSpan.textContent = item.timeStr;
    li.append(textSpan, timeSpan);
    eventLogListEl.appendChild(li);
  }
}

function renderOccupantTimer() {
  if (!autoSpawnEnabled) {
    nextOccupantTextEl.textContent = 'Auto arrivals paused';
    nextOccupantFillEl.style.width = '0%';
    return;
  }
  const sec = (spawnCountdownMs / 1000).toFixed(1);
  const pct = Math.max(0, Math.min(100, ((spawnIntervalMs - spawnCountdownMs) / spawnIntervalMs) * 100));
  nextOccupantTextEl.textContent = `Next occupant in ${sec}s`;
  nextOccupantFillEl.style.width = `${pct.toFixed(1)}%`;
}

function getStatusPresentation(snap) {
  switch (snap.status) {
    case ELEVATOR_STATUS.IDLE:
      return {
        label: 'IDLE AT LOBBY',
        cls: 'idle',
        detail: 'Ready for floor call or cabin selection.',
      };
    case ELEVATOR_STATUS.MOVING_TO_CALL:
      return {
        label: `CALL → ${snap.targetFloor}F`,
        cls: 'moving',
        detail: `Answering ${snap.activeCall?.floor}F ${snap.activeCall?.direction?.toUpperCase()} hall call.`,
      };
    case ELEVATOR_STATUS.DOOR_OPENING:
    case ELEVATOR_STATUS.WAITING_FOR_PANEL:
      return {
        label: 'SELECT FLOOR',
        cls: 'waiting',
        detail: `Paused at ${snap.displayFloor}F — click a floor button within 5s.`,
      };
    case ELEVATOR_STATUS.DOOR_CLOSING_FOR_TRIP:
    case ELEVATOR_STATUS.MOVING_TO_DESTINATION:
      return {
        label: `GOING TO ${snap.cabinDestination}F`,
        cls: 'moving',
        detail: `Carrying passenger to Floor ${snap.cabinDestination}.`,
      };
    case ELEVATOR_STATUS.DOOR_OPENING_DROPOFF:
    case ELEVATOR_STATUS.DROPPING_OFF:
      return {
        label: `ARRIVED AT ${snap.displayFloor}F`,
        cls: 'waiting',
        detail: 'Doors open — passenger disembarking.',
      };
    case ELEVATOR_STATUS.DOOR_CLOSING_IDLE:
      return {
        label: 'CLOSING DOORS',
        cls: 'idle',
        detail: 'Checking FIFO queue for next request.',
      };
    case ELEVATOR_STATUS.RETURNING_TO_1:
      return {
        label: 'RETURNING TO 1F',
        cls: 'returning',
        detail: 'No queued requests — returning to ground floor.',
      };
    default:
      return { label: snap.status, cls: 'idle', detail: '' };
  }
}

function createOccupantNode(occ) {
  const wrap = document.createElement('div');
  wrap.className = 'occupant-figure';
  wrap.title = `${occ.name} wants to go ${occ.direction.toUpperCase()} to Floor ${occ.desiredFloor}`;

  const bubble = document.createElement('div');
  bubble.className = `occupant-bubble ${occ.called ? 'called' : ''}`;
  const arrow = occ.direction === 'up' ? '▲' : '▼';
  bubble.textContent = occ.called
    ? `${occ.name}: Waiting (${arrow})`
    : `${occ.name}: Press ${arrow}`;

  const avatar = document.createElement('div');
  avatar.className = 'person-avatar';
  avatar.style.setProperty('--coat-color', COAT_PALETTE[occ.id % COAT_PALETTE.length]);

  const head = document.createElement('div');
  head.className = 'person-head';
  const body = document.createElement('div');
  body.className = 'person-body';
  const legs = document.createElement('div');
  legs.className = 'person-legs';
  legs.innerHTML = '<span></span><span></span>';

  avatar.append(head, body, legs);
  wrap.append(bubble, avatar);
  return wrap;
}

function render() {
  const snap = engine.getSnapshot();
  const nowPerf = performance.now();

  // 1. Position elevator car, cable, counterweight, doors, and sheave
  const carTopPx = (FLOOR_COUNT - snap.currentFloor) * FLOOR_HEIGHT_PX + CAR_TOP_MARGIN_PX;
  elevatorCarEl.style.transform = `translateY(${carTopPx.toFixed(2)}px)`;
  hoistCableEl.style.height = `${Math.max(0, carTopPx).toFixed(2)}px`;

  const cwTopPx = (snap.currentFloor - 1) * FLOOR_HEIGHT_PX + 28;
  counterweightEl.style.transform = `translateY(${cwTopPx.toFixed(2)}px)`;

  const wheelDeg = (snap.currentFloor - 1) * 220;
  sheaveWheelEl.style.transform = `rotate(${wheelDeg.toFixed(1)}deg)`;

  const doorSlidePct = snap.doorOpenProgress * 86;
  carDoorLeftEl.style.transform = `translateX(-${doorSlidePct.toFixed(1)}%)`;
  carDoorRightEl.style.transform = `translateX(${doorSlidePct.toFixed(1)}%)`;

  const isMoving =
    snap.status === ELEVATOR_STATUS.MOVING_TO_CALL ||
    snap.status === ELEVATOR_STATUS.MOVING_TO_DESTINATION ||
    snap.status === ELEVATOR_STATUS.RETURNING_TO_1;
  elevatorCarEl.classList.toggle('moving', isMoving);
  elevatorCarEl.classList.toggle('doors-open', snap.doorOpenProgress > 0.25);

  const dirGlyph = snap.direction === 'up' ? '▲' : snap.direction === 'down' ? '▼' : '•';
  carMiniFloorEl.textContent = String(snap.displayFloor);
  carMiniDirEl.textContent = dirGlyph;

  // Cabin rider inside elevator car (update DOM only when rider changes)
  const riderKey = snap.occupantInCabin
    ? `${snap.occupantInCabin.id}:${snap.occupantInCabin.desiredFloor}`
    : 'none';
  if (riderKey !== prevRiderKey) {
    prevRiderKey = riderKey;
    cabinRiderSlotEl.innerHTML = '';
    if (snap.occupantInCabin) {
      const occ = snap.occupantInCabin;
      const tag = document.createElement('div');
      tag.className = 'cabin-rider-tag';
      tag.textContent = `→ ${occ.desiredFloor}F`;

      const avatar = document.createElement('div');
      avatar.className = 'person-avatar';
      avatar.style.setProperty('--coat-color', COAT_PALETTE[occ.id % COAT_PALETTE.length]);
      avatar.innerHTML =
        '<div class="person-head"></div><div class="person-body"></div><div class="person-legs"><span></span><span></span></div>';
      cabinRiderSlotEl.append(tag, avatar);
    }
  }

  // 2. Floor rows & Hall call buttons
  for (let floor = 1; floor <= FLOOR_COUNT; floor += 1) {
    const rowEl = floorRows.get(floor);
    const isStoppedHere =
      snap.doorOpenProgress > 0.1 && snap.displayFloor === floor;
    rowEl.classList.toggle('floor-active-stop', isStoppedHere);

    const waitingOnFloor = snap.occupantsWaiting.filter((o) => o.floor === floor);
    const exited = departedBadges.get(floor);
    let exitedText = '';
    if (exited) {
      if (nowPerf < exited.expiresAt) {
        exitedText = exited.text;
      } else {
        departedBadges.delete(floor);
      }
    }

    const laneKey =
      waitingOnFloor.map((o) => `${o.id}:${o.called ? 1 : 0}`).join(',') +
      `|${exitedText}`;
    if (laneKey !== prevLaneKeys.get(floor)) {
      prevLaneKeys.set(floor, laneKey);
      const laneEl = document.getElementById(`occupants-floor-${floor}`);
      laneEl.innerHTML = '';

      waitingOnFloor.forEach((occ) => {
        laneEl.appendChild(createOccupantNode(occ));
      });

      if (exitedText) {
        const badge = document.createElement('div');
        badge.className = 'occupant-bubble exited';
        badge.textContent = `✓ ${exitedText}`;
        laneEl.appendChild(badge);
      }
    }
  }

  for (const btn of callButtons) {
    const floor = Number(btn.dataset.floor);
    const direction = btn.dataset.direction;
    const isServing =
      snap.status === ELEVATOR_STATUS.MOVING_TO_CALL &&
      snap.activeCall?.floor === floor &&
      snap.activeCall?.direction === direction;
    const isQueued = snap.callQueue.some(
      (req) => req.floor === floor && req.direction === direction
    );
    const hasUncalledOccupant = snap.occupantsWaiting.some(
      (occ) => occ.floor === floor && occ.direction === direction && !occ.called
    );

    btn.classList.toggle('active-serving', isServing);
    btn.classList.toggle('active-queued', !isServing && isQueued);
    btn.classList.toggle('needs-click', !isServing && !isQueued && hasUncalledOccupant);
  }

  // 3. Control Panel Display & Buttons
  panelFloorNumEl.textContent = String(snap.displayFloor);
  panelDirArrowEl.textContent = dirGlyph;

  const statusMeta = getStatusPresentation(snap);
  panelStatusBadgeEl.textContent = statusMeta.label;
  panelStatusBadgeEl.className = `status-badge ${statusMeta.cls}`;
  panelStatusDetailEl.textContent = statusMeta.detail;

  const isWaitingForPanel = snap.status === ELEVATOR_STATUS.WAITING_FOR_PANEL;
  waitTimerBoxEl.classList.toggle('active', isWaitingForPanel);
  waitTimerBoxEl.classList.toggle(
    'urgent',
    isWaitingForPanel && snap.waitRemainingMs <= 1600
  );

  if (isWaitingForPanel) {
    const secLeft = (snap.waitRemainingMs / 1000).toFixed(1);
    const pct = (snap.waitRemainingMs / snap.waitForPanelMs) * 100;
    waitSecondsLabelEl.textContent = `${secLeft}s`;
    waitProgressFillEl.style.width = `${pct.toFixed(1)}%`;
  } else {
    waitSecondsLabelEl.textContent = '5.0s';
    waitProgressFillEl.style.width = '0%';
  }

  const panelAcceptingInput =
    snap.status === ELEVATOR_STATUS.WAITING_FOR_PANEL ||
    snap.status === ELEVATOR_STATUS.DOOR_OPENING ||
    snap.status === ELEVATOR_STATUS.IDLE ||
    snap.status === ELEVATOR_STATUS.RETURNING_TO_1 ||
    snap.status === ELEVATOR_STATUS.DROPPING_OFF ||
    snap.status === ELEVATOR_STATUS.DOOR_OPENING_DROPOFF;

  for (const btn of panelButtons) {
    const targetFloor = Number(btn.dataset.targetFloor);
    btn.disabled = !panelAcceptingInput;
    btn.classList.toggle('ready-prompt', isWaitingForPanel);
    btn.classList.toggle('selected-dest', snap.cabinDestination === targetFloor);
    btn.classList.toggle(
      'at-current',
      !isMoving && snap.displayFloor === targetFloor
    );
  }

  if (snap.occupantInCabin) {
    riderPromptEl.className = 'rider-prompt has-rider';
    riderPromptEl.textContent = `Passenger inside (${snap.occupantInCabin.name}): Select Floor ${snap.occupantInCabin.desiredFloor} on the control panel!`;
  } else if (isWaitingForPanel) {
    riderPromptEl.className = 'rider-prompt has-rider';
    riderPromptEl.textContent = `Cabin waiting at ${snap.displayFloor}F — click a destination floor or elevator proceeds in ${(snap.waitRemainingMs / 1000).toFixed(1)}s.`;
  } else {
    riderPromptEl.className = 'rider-prompt';
    riderPromptEl.textContent = 'No passenger currently inside cabin.';
  }

  // 4. FIFO Queue Card
  queueCountBadgeEl.textContent = `${snap.totalActiveCalls} / ${snap.maxRequests}`;
  queueCountBadgeEl.classList.toggle(
    'full',
    snap.totalActiveCalls >= snap.maxRequests
  );

  const hasServing =
    snap.status === ELEVATOR_STATUS.MOVING_TO_CALL && snap.activeCall;
  const queueKey =
    (hasServing ? `S:${snap.activeCall.id}` : 'S:none') +
    '|' +
    snap.callQueue.map((r) => r.id).join(',');

  if (queueKey !== prevQueueKey) {
    prevQueueKey = queueKey;
    fifoQueueListEl.innerHTML = '';

    if (!hasServing && snap.callQueue.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'queue-empty';
      empty.textContent = 'Queue empty — elevator returns to 1F when idle.';
      fifoQueueListEl.appendChild(empty);
    } else {
      if (hasServing) {
        const chip = document.createElement('span');
        chip.className = 'fifo-chip serving';
        const arrow = snap.activeCall.direction === 'up' ? '▲' : '▼';
        chip.innerHTML = `<span class="fifo-chip-pos">ACTIVE</span> ${snap.activeCall.floor}F ${arrow}`;
        fifoQueueListEl.appendChild(chip);
      }
      snap.callQueue.forEach((req, idx) => {
        const chip = document.createElement('span');
        chip.className = 'fifo-chip';
        const arrow = req.direction === 'up' ? '▲' : '▼';
        chip.innerHTML = `<span class="fifo-chip-pos">#${idx + 1}</span> ${req.floor}F ${arrow}`;
        fifoQueueListEl.appendChild(chip);
      });
    }
  }

  // 5. Stats & Occupant timer
  statTripsEl.textContent = `Trips: ${snap.stats.tripsCompleted}`;
  statCallsEl.textContent = `Calls: ${snap.stats.callsServed}`;
  renderOccupantTimer();
}

// Animation Loop
let lastFrameTime = performance.now();

function loop(now) {
  const deltaMs = Math.min(100, Math.max(0, now - lastFrameTime));
  lastFrameTime = now;

  engine.tick(deltaMs);

  if (autoSpawnEnabled) {
    spawnCountdownMs -= deltaMs;
    if (spawnCountdownMs <= 0) {
      engine.spawnOccupant();
      spawnCountdownMs = spawnIntervalMs;
    }
  }

  render();
  requestAnimationFrame(loop);
}

// Initial boot: log readiness and spawn one welcoming occupant after 1.5s
addLog('Delegated handlers active (Floors: 1, Panel: 1)', 'ok');
spawnCountdownMs = 1500;
render();
requestAnimationFrame(loop);
