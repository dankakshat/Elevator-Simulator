# Elevator Control Simulator

An interactive, architectural cross-section **4-floor Elevator Simulator** built with zero-dependency vanilla JavaScript (ES Modules), HTML5, CSS3, and the Web Audio API. Created from the [`florinpop17/app-ideas` — Elevator App (Tier 3: Advanced)](https://github.com/florinpop17/app-ideas/blob/master/Projects/3-Advanced/Elevator-App.md) specification.

---

## Screenshots & Interactive Walkthrough

### 1. Active Travel, Occupant Prompt & FIFO Call Queue
![Elevator moving between floors with waiting occupant and FIFO queue](docs/images/elevator-in-motion.png)

- **Building Cross-Section (Left):** Shows all four levels (`4F Penthouse`, `3F Studio`, `2F Lounge`, `1F Lobby`), floor-appropriate hall call stations (`1F` Up only, `2F` & `3F` Up/Down, `4F` Down only), animated hoist cables, rooftop sheave pulley, and a synchronized counterweight moving opposite the elevator car.
- **Occupant Prompts:** **Maya** arrives on `1F Lobby` with a callout (`Maya: Press ▲`) prompting the user to press the `1F ▲` call button.
- **FIFO Queue Tracking:** Clicking `3F ▲` then `2F ▼` dispatches the elevator to `3F` first (`ACTIVE 3F ▲`) while queuing `#1 2F ▼` strictly in click order.

---

### 2. Arrival Chime, Cabin Boarding & 5-Second Selection Window
![Elevator doors open at Floor 2 with boarded passenger and active 5-second countdown](docs/images/control-panel-selection.png)

- **Arrival & Boarding:** Upon reaching the called floor (`2F`), the dual-tone arrival chime plays (`Ding! Arrived 2F`), bi-parting cabin doors slide open, and the matching waiting occupant boards the elevator (`→ 1F`).
- **5-Second Destination Window:** The Car Operating Panel (`COP`) enters `SELECT FLOOR`, activating the **5.0s** countdown bar and prompting `Passenger inside (Maya): Select Floor 1 on the control panel!`.
- **Timeout Behavior:** If no control-panel floor button is pressed within 5 seconds, the doors automatically close and the elevator proceeds to the next queued hall call — or returns to `1F Lobby` if the queue is empty.

---

### 3. Queue Capacity Cap & Overflow Warning
![Queue full at 4/4 with red overflow warning banner and top indicator](docs/images/queue-overflow-warning.png)

- **Configurable Queue Limit:** By default, up to **4** active/queued hall requests are permitted (adjustable from `3` to `6` via the `Max` selector).
- **Overflow Protection:** Attempting to add a 5th request (`1F ▲`) when the queue is at `4 / 4` rejects the excess call, plays a two-pulse warning tone, flashes `Warning: Queue Full!`, and displays the inline alert banner (`⚠ Max 4 requests exceeded! Rejected 1F UP.`).

---

## How It Works

### 1. Single-Event-Handler DOM Delegation (Constraints)
Rather than attaching separate `click` listeners to each of the 6 hall buttons and 4 control-panel buttons, the UI uses **exactly two delegated event listeners** in [`src/main.js`](src/main.js):

1. **Floor Hall Buttons (`handleFloorCallClick`)**
   - Attached once to `#building-floors`.
   - Uses `event.target.closest('button[data-floor][data-direction]')` to extract `floor` and `direction` (`up` / `down`) and route the call to `engine.requestFloorCall(floor, direction)`.
2. **Control Panel Buttons (`handleControlPanelClick`)**
   - Attached once to `#control-panel-buttons`.
   - Uses `event.target.closest('button[data-target-floor]')` to extract the selected floor and route it to `engine.selectCabinFloor(targetFloor)`.

Both interactions are recorded in the live **Event Handler Log** panel.

---

### 2. Elevator State Machine & FIFO Dispatch
The simulation logic lives in [`src/elevatorEngine.js`](src/elevatorEngine.js) as a pure, time-stepped state machine (`ElevatorEngine`) decoupled from the DOM so every transition can be unit-tested deterministically.

```mermaid
stateDiagram-v2
    [*] --> IDLE : Starts at 1F
    IDLE --> MOVING_TO_CALL : Hall call queued (FIFO)
    IDLE --> MOVING_TO_DESTINATION : Cabin panel clicked

    MOVING_TO_CALL --> DOOR_OPENING : Reached call floor (Chime)
    DOOR_OPENING --> WAITING_FOR_PANEL : Doors open (Start 5.0s timer)

    WAITING_FOR_PANEL --> DOOR_CLOSING_FOR_TRIP : Panel floor clicked within 5s
    WAITING_FOR_PANEL --> DOOR_CLOSING_IDLE : 5s timer expired

    DOOR_CLOSING_FOR_TRIP --> MOVING_TO_DESTINATION : Doors closed
    MOVING_TO_DESTINATION --> DOOR_OPENING_DROPOFF : Reached destination (Chime)
    DOOR_OPENING_DROPOFF --> DROPPING_OFF : Occupant exits
    DROPPING_OFF --> DOOR_CLOSING_IDLE : Drop-off pause complete

    DOOR_CLOSING_IDLE --> MOVING_TO_CALL : Next FIFO call in queue
    DOOR_CLOSING_IDLE --> RETURNING_TO_1 : Queue empty & floor != 1
    DOOR_CLOSING_IDLE --> IDLE : Queue empty & at 1F

    RETURNING_TO_1 --> MOVING_TO_CALL : Interrupted by new hall call
    RETURNING_TO_1 --> IDLE : Reached 1F Lobby
```

#### Key Behavioral Rules
- **Strict FIFO Queue:** Requests are appended to `callQueue` and shifted from the front in exact click sequence (`Array.prototype.shift()`), rather than re-ordering by nearest floor.
- **Duplicate Protection:** Clicking a hall call button that is already en route or queued does not create duplicate stops.
- **Interruptible Return to 1F:** When idle above Floor `1` with an empty queue, the elevator travels back down to `1F Lobby` (`RETURNING_TO_1`). If a new call arrives mid-descent, it immediately diverts to answer that request.

---

### 3. Synthesized Web Audio (`src/audio.js`)
[`SoundEffects`](src/audio.js) generates all audio procedurally using the browser's `AudioContext` (no external MP3/WAV assets required):
- **Arrival Chime (`playArrivalChime`)**: Dual-tone bell (`E5` 659.25 Hz → `A5` 880 Hz) layered with subtle octave harmonics and exponential decay.
- **Overflow Warning (`playWarningBeep`)**: Low-pass filtered two-pulse sawtooth alert (`260 Hz` → `195 Hz`) when `maxRequests` is exceeded.
- **Button Clicks & Occupant Cues**: Short triangle micro-switch click feedback and a soft `C5` bell when a new occupant arrives.

---

### 4. Random Occupant Arrivals & Custom Interval
- When **Occupant Arrivals** is `ON`, `ElevatorEngine.spawnOccupant()` places a new occupant on a floor with a valid direction (`up` on 1F, `up`/`down` on 2F–3F, `down` on 4F) and a consistent destination floor.
- Users can trigger arrivals manually anytime with **`+ Spawn Occupant`** or customize the automatic arrival cadence between **2 and 60 seconds** using the slider or numeric input.

---

## Specification Checklist

### Core Constraints & User Stories
- [x] **Single event handler** for all floor Up/Down buttons (`handleFloorCallClick` on `#building-floors`).
- [x] **Single event handler** for all elevator control panel buttons (`handleControlPanelClick` on `#control-panel-buttons`).
- [x] Cross-section diagram of a 4-floor building with elevator shaft, car, `1F` Up, `2F`/`3F` Up & Down, and `4F` Down buttons.
- [x] Side-mounted elevator control panel with buttons for Floors `1`–`4`.
- [x] Floor call buttons queue and service requests strictly in **FIFO** click order.
- [x] Smooth vertical elevator animation up and down the shaft.
- [x] Control panel selects destination floor.
- [x] **5-second pause** waiting for control-panel input before proceeding to the next call request.
- [x] Automatic **return to Floor 1** when no requests remain.

### Bonus Features
- [x] **Warning sound & visual alert** when pending requests exceed the configured maximum limit.
- [x] **Arrival chime sound** whenever the elevator arrives at a requested floor.
- [x] **Randomly arriving occupants** on floors prompting the user to press the corresponding Up/Down call button.
- [x] **Configurable arrival interval** (in seconds) between new occupants arriving.

---

## Project Structure

```text
elevator-app/
├── index.html                   # Building cross-section, COP panel, queue & controls markup
├── styles.css                   # Architectural slate/brass theme, shaft layout & animations
├── package.json                 # ES module configuration and Node test script
├── src/
│   ├── elevatorEngine.js        # Pure FIFO elevator state machine & occupant logic
│   ├── audio.js                 # Web Audio API synthesizer (chime, warning, clicks)
│   └── main.js                  # Single-handler DOM delegation, 60fps loop & UI rendering
├── tests/
│   └── elevatorEngine.test.js   # Unit tests covering FIFO, 5s pause, return-to-1F & limits
└── docs/
    └── images/
        ├── elevator-in-motion.png
        ├── control-panel-selection.png
        └── queue-overflow-warning.png
```

---

## Running Locally & Testing

> **Note:** Because the app uses native ES Modules (`<script type="module">`), serve the directory over HTTP rather than opening `index.html` directly via `file://`.

### Start a Local Server
Using Python 3:
```bash
python -m http.server 4173 --bind 127.0.0.1
```
Or using Node.js:
```bash
npx serve -l 4173 .
```
Then open **http://127.0.0.1:4173** in your browser.

### Run Unit Tests
Requires Node.js 18+ (uses the built-in `node:test` runner, zero npm installs required):
```bash
npm test
```
Or directly:
```bash
node --test tests/elevatorEngine.test.js
```
