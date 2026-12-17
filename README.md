# Smart Parking Finder — Live Simulation

An interactive, zero-dependency browser simulation of an IoT-enabled Smart Parking Finder system. Watch vehicles enter a 48-bay multi-zone parking facility, get matched to optimal spots in real time, follow A\* lane navigation paths, and dynamically reroute when bay sensors go offline.

## Features

- **48-Bay Multi-Zone Parking Lot**:
  - **Zone A · Standard** (24 bays) — general commuter parking
  - **Zone B · EV Charging** (12 bays) — electric vehicle bays with live charging progress bars
  - **Zone C · Accessible** (6 bays) — priority bays closest to the Plaza Entrance
  - **Zone D · Express** (6 bays) — short-stay bays near the Exit Gate
- **Four Switchable Routing & Spot-Selection Modes**:
  - **A\* + Multi-Factor Heuristic (Default)** — shortlists candidate bays and scores them with a weighted heuristic $H(\text{spot}, \text{vehicle})$ combining congestion-aware A\* driving cost, walking distance to the Plaza Entrance (or Exit Gate for Express), live aisle congestion, zone affinity, and zone load balance.
  - **A\* + Nearest Entrance** — greedily picks the closest compatible bay to the Plaza Entrance and routes via A\*.
  - **A\* + Zone Balanced** — weights spot selection toward under-utilized zones before routing via A\*.
  - **Unassisted: Blind Cruise** — disables smart guidance so vehicles cruise lanes searching for open spots, letting you compare average search time and estimated CO₂ savings.
- **Selectable A\* Pathfinding Heuristics & Frontier Visualization**:
  - Switch live between **Manhattan ($L_1$)** (grid-exact & admissible for orthogonal lanes), **Euclidean ($L_2$)**, and **Dijkstra ($h = 0$)** to compare average nodes expanded per route.
  - Toggle **Show A\* Explored Nodes** to highlight the exact search nodes expanded for the guided/selected vehicle, and inspect per-car A\* node counts and heuristic score breakdowns in the Inspector.
- **Traffic Management & Collision Avoidance**:
  - **Right-Hand Traffic (RHT) Lanes** — road waypoints automatically offset to separate opposing flows on every horizontal and vertical aisle.
  - **Intersection Traffic Controller** — manages exclusive right-of-way clearance at all 9 road intersections with priority queuing (preventing cross-traffic collisions and starvation).
  - **Adaptive Headway & Predictive Safety Envelope** — vehicles smoothly decelerate behind slower traffic, wait for clear aisles before reversing out of bays, and enforce a hard predictive safety envelope so vehicles never overlap (`0` collisions even under Rush Hour load).
  - Toggle **Show Intersection Traffic Control** to view live right-of-way signals and vehicle yield radar arcs, and track **Traffic Yields** and **Collisions** in the Live Metrics panel.
- **Interactive Controls & Live Fault Injection**:
  - **Dispatch Guided Car** — spawn a highlighted vehicle (Standard, EV, Accessible, or Express) with a live guidance banner and animated route.
  - **Rush Burst (+6)** — simulate sudden peak-hour arrivals.
  - **Bay & Vehicle Inspector** — click any bay to view telemetry or simulate a sensor fault/block (incoming vehicles dynamically reroute in real time); click any moving car to inspect its state, search time, and route.
  - **Traffic & Playback Controls** — pause/resume, reset, `0.5×`–`4×` speed, arrival rate and stay duration sliders, plus toggles for active route overlays and IoT sensor beams.
- **Real-Time Telemetry Dashboard**:
  - Available spots, occupancy percentage, average search time, cars served, estimated CO₂ saved, occupancy sparkline chart, per-zone availability bars, and a live system event feed.

## Quick Start

**Requirement:** Node.js 18+ (for the built-in static server, no `npm install` required).

```bash
node serve.mjs
```

Then open [http://127.0.0.1:4173](http://127.0.0.1:4173) in your browser.

You can also override the port with the `PORT` environment variable:

```bash
PORT=8080 node serve.mjs
```

## Project Structure

```text
Smart Parking Finder/
├── index.html          # Application shell, controls, and telemetry sidebar
├── styles.css          # Dark control-room theme and responsive layout
├── serve.mjs           # Zero-dependency Node.js static file server
├── README.md
└── js/
    ├── config.js       # World geometry, zone definitions, vehicle classes, 48-bay generator
    ├── pathfinding.js  # Lane navigation graph, A* shortest-path solver, blind-cruise loop
    ├── simulation.js   # Core simulation engine, spot assignment, rerouting, metrics
    ├── renderer.js     # High-DPI HTML5 Canvas renderer and hit-testing
    └── main.js         # Animation loop, UI bindings, inspector, and sparkline chart
```

## Bay Sensor States

| Color | Status | Meaning |
| --- | --- | --- |
| Green | **Free** | Bay is open and available for assignment |
| Amber | **Reserved** | Bay is assigned to an inbound guided vehicle |
| Red | **Occupied** | Vehicle is currently parked in the bay |
| Gray (`×`) | **Blocked** | Bay is out of service / sensor fault active |
