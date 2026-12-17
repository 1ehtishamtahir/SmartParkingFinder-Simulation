# Smart Parking Finder — Real-Time IoT, Routing & Dynamic Pricing Simulation

<p align="center">
  <strong>Zero-dependency, deterministic browser simulation of a 48-bay smart parking facility with A* navigation, deadlock-free traffic control, repeatable algorithm benchmarks, advance bay reservations, and dynamic surge pricing.</strong>
</p>

<p align="center">
  <img alt="Zero Dependencies" src="https://img.shields.io/badge/dependencies-0%20(Vanilla%20ES%20Modules)-10b981?style=flat-square" />
  <img alt="Node 18+" src="https://img.shields.io/badge/node-18%2B-3b82f6?style=flat-square" />
  <img alt="Tests Passing" src="https://img.shields.io/badge/tests-25%20passing%20(4%20suites)-06b6d4?style=flat-square" />
  <img alt="Collisions" src="https://img.shields.io/badge/collisions-0%20across%20benchmarks-10b981?style=flat-square" />
</p>

---

## Why This Project Exists

Most parking demos animate cars moving to free squares without modeling real-world congestion, unfair algorithm comparisons, or operational edge cases. **Smart Parking Finder** models the full operational loop in pure HTML5 Canvas, CSS, and JavaScript ES modules — with **no frameworks, no build step, and no external packages**:

- **Deterministic Algorithm Benchmarking** — compare 4 routing strategies on the exact same seeded traffic scenario (`Seed 42`) with fairness metrics (walk distance, total journey time, still-searching backlog, wrong-zone parks, CO₂, and revenue) and one-click CSV export.
- **Advance Reservations** — reserve a compatible bay before arrival with a unique `SPF-XXXX` entry code, live demo-time countdown, automatic A\* arrival guidance, Cancel / No-Show release, and automatic bay reassignment on sensor faults.
- **Dynamic Pricing & Revenue** — occupancy-based surge multipliers (`1.00×` / `1.25×` / `1.50×`), strict Accessible bay surge exemption, rate locking at booking/assignment, 15-minute minimum billing, live receipts, and per-zone revenue tracking.
- **Deadlock-Free Multi-Agent Traffic** — Right-Hand Traffic (RHT) lanes, exclusive 9-intersection right-of-way locks with stall timeouts, unparking exit-corridor claims, strictly antisymmetric priority resolution, and a last-resort deadlock watchdog (`0` collisions).

---

## System Architecture

```mermaid
flowchart LR
    UI["Control-Room UI<br/>index.html + main.js"] --> SIM["ParkingSimulation<br/>js/simulation.js"]
    SIM --> CFG["48-Bay Facility & Pricing Rules<br/>js/config.js"]
    SIM --> ASTAR["Road Graph & A* Solver<br/>js/pathfinding.js"]
    SIM --> REN["High-DPI Canvas Renderer<br/>js/renderer.js"]
    EXP["Isolated Benchmark Runner<br/>js/experiment.js"] --> SIM
    UI --> EXP
```

### 48-Bay Multi-Zone Facility

| Zone | Bays | Vehicle Affinity | Base Rate | Surge Exempt? | Location |
| --- | :---: | --- | :---: | :---: | --- |
| **Zone A · Standard** | 24 (`A-01`–`A-24`) | General commuter traffic | `$4.00/hr` | No | West block |
| **Zone B · EV Charging** | 12 (`B-01`–`B-12`) | Electric vehicles (live charge bars) | `$6.00/hr` | No | East-center block |
| **Zone C · Accessible** | 6 (`C-01`–`C-06`) | Priority / accessible vehicles | `$3.00/hr` | **Yes (always `1.00×`)** | Northeast (closest to Plaza Entrance) |
| **Zone D · Express** | 6 (`D-01`–`D-06`) | Short-stay rapid turnaround | `$7.00/hr` | No | Southeast (closest to Exit Gate) |

---

## Feature Showcase

### 1. Algorithm Experiment Mode (Seeded & Fair)

Run an apples-to-apples benchmark across all four routing strategies in isolated `ParkingSimulation` instances without resetting or disturbing the live canvas simulation.

- **Fixed Scenario**: Seed `42` (Mulberry32 PRNG + Fisher-Yates shuffle), `120` simulation seconds per mode, arrival rate `65`, average stay `18s`, Manhattan (`L₁`) A\* heuristic, and fixed `1/30s` time steps executed in non-blocking UI chunks.
- **Zone Balanced Candidate Pool**: Unlike `A* + Nearest Entrance` (which restricts candidates to the first preferred zone with a free bay), `A* + Zone Balanced` evaluates free bays across **all** preferred zones using `walkDist × 0.55 + zoneOccupancy × 520 + secondaryPrefOffset`, allowing heavily loaded primary zones to spill into lightly loaded secondary zones while keeping nearer primary bays preferred at similar loads.
- **Fairness Metrics**: Tracks **Avg Walk** (`spot.distToPlaza × 0.14` m), **Avg Journey** (`avgSearchTime + avgWalk / 1.4` at `1.4 m/s` walking speed), **Still Searching** backlog, **Wrong-Zone Parks**, **Est. CO₂ Emitted** (including completed, turned-away, and incomplete search distances at `0.12 g/m`), **Total Revenue**, and **Avg Fee**.
- **One-Click CSV Export**: Downloads `smart-parking-experiment-seed-42.csv` directly via browser `Blob` with full column headers and an empty A\* node field for Blind Cruise.

![Algorithm Experiment Results — Seed 42](docs/images/experiment-results.png)

#### Verified Seed-42 Benchmark Results (`120s` per mode, `Arrival 65`, `Dwell 18s`)

| Mode | Avg Search Time | Avg Search Dist | Avg Walk | Avg Journey | Avg Wait | Served | Still Searching | Wrong-Zone | Avg A\* Nodes | Est. CO₂ | Collisions | Total Revenue | Avg Fee |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A\* + Multi-Factor Heuristic** | 6.57s | 88.2m | 61.0m | 50.18s | 0.10s | **42** | **3** | **0** | 11.7 | 458.9g | **0** | \$73.25 | \$1.47 |
| **A\* + Nearest Entrance** | 8.05s | 110.3m | 53.6m | 46.34s | 0.11s | **42** | **3** | **0** | 18.8 | 570.0g | **0** | \$71.89 | \$1.50 |
| **A\* + Zone Balanced** | 8.73s | 119.9m | **50.5m** | **44.78s** | 0.15s | **42** | **3** | **0** | 21.4 | 618.5g | **0** | \$74.92 | \$1.56 |
| **Unassisted: Blind Cruise** | **5.54s** | **74.1m** | 74.6m | 58.84s | **0.06s** | 40 | 5 | 5 | — | **402.9g** | **0** | \$76.57 | \$1.56 |

> **Honest Interpretation:** At low occupancy, Blind Cruise finishes driving fastest (`5.54s`) and emits less search CO₂ (`402.9g`) because it grabs the first open bay near the entry gate. Smart modes trade slightly longer in-lot driving for **8.7s–14.1s shorter total door-to-plaza journeys**, **0 wrong-zone parks** (vs `5`), and **higher completion** (`42` served / `3` still searching vs `40` / `5`). Revenue is intentionally not highlighted as "best".

---

### 2. Advance Reservation & Entry Passes

Drivers can book a compatible bay before arrival from the **Advance Reservation** card (in-memory session state, demo time `1s = 1 parking minute`).

```mermaid
stateDiagram-v2
    [*] --> booked: Reserve Bay (locks bay + rate)
    booked --> arrived: Due at arrivalAt (A* guided spawn)
    booked --> cancelled: Cancel / Fault with no alternate bay
    booked --> expired: No-Show grace expires (bay released)
    arrived --> parked: Enters booked bay
    parked --> completed: Unparks & exits (receipt issued)
```

- **Distinct `Booked` vs. `Reserved` States**:
  - **Booked** (cyan bay & LED) — held for a future arrival; ambient arrivals and Blind Cruise vehicles cannot take it.
  - **Reserved** (amber bay & LED) — assigned to an inbound vehicle actively driving inside the lot.
- **Entry Pass & Rate Lock**: Generates a unique `SPF-XXXX` entry code, validates and normalizes plates (`/^[A-Z0-9-]{3,12}$/`), prevents duplicate active plates, displays a live demo-time countdown, and locks the hourly rate at booking time with a 30-demo-minute estimate.
- **Automatic Guidance & Fault Resilience**: Due reservations spawn automatically with A\* guidance (even when live mode is Blind Cruise). Blocking a `booked` bay via the Inspector automatically reassigns the reservation to another suitable free bay while preserving its locked rate (or cancels cleanly if no alternate bay is free).

![Advance Reservation — Booked EV Bay and Entry Pass](docs/images/advance-reservation.png)

---

### 3. Dynamic Pricing, Surge Rules & Live Receipts

All pricing is **simulated only** (no payment gateway or real card collection) using **demo time** (`1` simulation second = `1` parking minute).

| Lot Occupancy (`occupied + reserved + booked`) | Multiplier | Standard | EV Charging | Accessible | Express |
| --- | :---: | :---: | :---: | :---: | :---: |
| Below `60%` | `1.00×` (Base) | `$4.00/hr` | `$6.00/hr` | `$3.00/hr` | `$7.00/hr` |
| `60%` to below `80%` | `1.25×` (Surge) | `$5.00/hr` | `$7.50/hr` | `$3.00/hr` | `$8.75/hr` |
| `80%` and above | `1.50×` (Surge) | `$6.00/hr` | `$9.00/hr` | **`$3.00/hr` (`1.00×`)** | `$10.50/hr` |

- **Rate Locking**: Normal arrivals lock at bay assignment; reservations lock at booking. Locked rates never change if occupancy later crosses a surge threshold or if a sensor fault reassigns a booked bay.
- **Fair Demo-Time Billing**: Only parked time (bay occupied → unpark start) is billed — search and driving time are never charged. Minimum charge is `15` demo minutes, rounded to the nearest cent (e.g., Standard `$4.00/hr` at `1.00×` for `18` demo minutes = `$4 × 18 / 60 = $1.20`). Cancelled and expired/No-Show reservations are billed `$0.00`.
- **Live Receipts & KPIs**: Every exiting vehicle generates a receipt shown in the **Pricing & Revenue** card (latest receipt + last 5 receipts), while **Live Metrics** tracks Total Revenue, Payments, and Average Fee.

![Dynamic Surge Pricing (1.50×) and Exit Receipts](docs/images/surge-pricing-receipt.png)

---

### 4. Traffic Management & Deadlock Prevention

- **Right-Hand Traffic (RHT) Lanes**: Road waypoints automatically offset (`±12px`) to separate opposing flows on every horizontal and vertical aisle, with opposite-parallel-lane passing exemptions so opposing traffic never deadlocks.
- **Unparking Exit-Corridor Right-of-Way**: Parked cars check full exit-corridor clearance and approaching traffic before pulling out; once committed, approaching lane cars yield outside the corridor (`56px` stop line), with a `3.5s` anti-starvation threshold.
- **Intersection Controller & Antisymmetric Priority**: Manages exclusive locks at all 9 road intersections with a `3.0s` non-progress stall timeout and `2.5s` reacquisition cooldown, backed by a shared strictly antisymmetric priority comparator and an `8.0s` last-resort deadlock watchdog (`0` collisions across all benchmarks).

---

## How to Run

**Requirement:** Node.js 18+ (zero external dependencies; no `npm install` required).

```bash
node serve.mjs
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173) in your browser. Override the port with `PORT=8080 node serve.mjs`.

For a guided 90-second live walkthrough covering all features, see [DEMO_SCRIPT.md](DEMO_SCRIPT.md).

---

## How to Test

Run all four built-in Node test suites from the repository root (`25` tests total, zero test frameworks):

```bash
node --test tests/traffic-deadlock.test.mjs
node --test tests/experiment.test.mjs
node --test tests/reservation.test.mjs
node --test tests/pricing.test.mjs
```

| Test Suite | Coverage | Tests |
| --- | --- | :---: |
| `tests/traffic-deadlock.test.mjs` | Unparking conflict, opposite-lane passing, intersection lock recovery, 300s multi-seed flow, Rush Burst / `arrivalRate=100`, Blind Cruise | 6 |
| `tests/experiment.test.mjs` | Seed-42 determinism across all 4 modes, fairness & journey-time invariants, Zone Balanced unequal vs. equal load synthetic test | 2 |
| `tests/reservation.test.mjs` | EV booking, plate validation, duplicate rejection, cancel, No-Show expiry, due arrival guidance, booked-bay protection, fault reassignment, reset | 9 |
| `tests/pricing.test.mjs` | Surge tiers, Accessible exemption, `$1.20` worked example & 15-min minimum, rate locking across surge, reservation receipt lock, revenue reconciliation, cancel/no-show `$0`, reset | 8 |

---

## Project Structure

```text
SmartParkingFinder-Simulation/
├── index.html                        # Control-room UI shell, sidebar cards, and experiment results table
├── styles.css                        # Dark telemetry theme, status pills, and responsive mobile layout
├── serve.mjs                         # Zero-dependency Node.js static file server
├── README.md                         # Project documentation and benchmark report
├── DEMO_SCRIPT.md                    # 90-second live walkthrough script
├── docs/
│   └── images/
│       ├── experiment-results.png    # Seed-42 15-column benchmark table capture
│       ├── advance-reservation.png   # Booked EV bay & entry pass capture
│       └── surge-pricing-receipt.png # 1.50× surge pricing & exit receipts capture
├── js/
│   ├── config.js                     # World geometry, zones, pricing tiers, vehicle classes, 48-bay generator
│   ├── pathfinding.js                # Lane navigation graph, A* solver (L1/L2/Dijkstra), blind-cruise loop
│   ├── simulation.js                 # Core engine, Mulberry32 RNG, deadlock-free traffic, reservations, pricing
│   ├── experiment.js                 # Deterministic multi-mode experiment runner & fairness metrics
│   ├── renderer.js                   # High-DPI HTML5 Canvas renderer and hit-testing
│   └── main.js                       # Animation loop, UI bindings, inspector, passes, receipts, CSV export
└── tests/
    ├── traffic-deadlock.test.mjs     # Traffic deadlock & collision-free flow regression suite
    ├── experiment.test.mjs           # Determinism, fairness metrics & Zone Balanced tests
    ├── reservation.test.mjs          # Advance reservation lifecycle & fault-reassignment tests
    └── pricing.test.mjs              # Dynamic surge, rate locking, billing & receipt tests
```

---

## Bay Sensor States

| Color | Status | Meaning |
| --- | --- | --- |
| Green | **Free** | Bay is open and available for assignment or advance booking |
| Cyan | **Booked** | Bay is held in advance for a future reservation not yet arrived |
| Amber | **Reserved** | Bay is assigned to an inbound vehicle actively driving to the bay |
| Red | **Occupied** | Vehicle is currently parked in the bay |
| Gray (`×`) | **Blocked** | Bay is out of service / sensor fault active |

---

## Known Limitations

- Reservations and pricing are **in-memory simulated demo features** — there is no backend, database, user accounts, or real payment processing.
- All reservation countdowns, stay durations, and billing use **demo time** (`1` simulation second = `1` parking minute).
- Under extreme continuous saturation (`arrivalRate = 100`, spawning every `0.75s` for `300s`), two queued vehicles briefly waited just over `10s` (`10.17s` and `10.57s`) before the deadlock watchdog recovered them; no permanent deadlock occurred and collisions remained `0`.
- In the fixed Seed-42 experiment scenario (`arrivalRate = 65`), **Unassisted: Blind Cruise** parks fastest (`5.54s`) and emits less total search CO₂ (`402.9g`) because it grabs the first open bay near the entry gate, but it has the longest total journey (`58.84s` vs `44.78s–50.18s`), `5` wrong-zone parks (`0` for smart modes), and more vehicles left still searching (`5` vs `3`); smart modes should not be claimed to save search time or CO₂ in that scenario.
