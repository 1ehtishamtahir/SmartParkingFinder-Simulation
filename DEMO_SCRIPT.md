# Smart Parking Finder — 90-Second Demo Script

**Before starting:** Run `node serve.mjs` and open `http://127.0.0.1:4173` in a desktop browser (`1400×900` or wider). Leave the live simulation running in **A\* + Multi-Factor Heuristic** at `1×` speed.

---

## 0:00 — Algorithm Experiment Mode (30s)

- **Click:** In the right sidebar under **Algorithm Experiment**, click **Run Algorithm Experiment**.
- **Wait (~4–5s):** Point out that the live canvas keeps running undisturbed while all four modes execute in isolated, seeded simulations (`Seed 42 · 120s per mode · Arrival 65 · Dwell 18s · Manhattan A*`).
- **Scroll down** to **Algorithm Experiment Results** and highlight:
  - **What to say:** *"We compare all four modes on the exact same seeded traffic scenario. Notice the fairness trade-off: at this moderate occupancy, Blind Cruise parks fastest in driving time (`5.54s`) and uses less search CO₂ (`402.9g`) because it takes the first open bay near the gate — so we don't claim smart modes win on search time or CO₂ here. Instead, look at the full driver outcome: **A\* + Zone Balanced** achieves the shortest walk (`50.5m`) and shortest total journey (`44.78s` vs `58.84s` for Blind Cruise, assuming `1.4 m/s` walking), while all three smart modes deliver `0` wrong-zone parks (vs `5` for Blind Cruise), fewer cars left still searching (`3` vs `5`), and `0` collisions. Revenue is shown for transparency and intentionally not highlighted as 'best'."*
- *(Optional click)* Click **Export CSV** to show instant browser download of `smart-parking-experiment-seed-42.csv`.

---

## 0:30 — Book an EV Bay in Advance (20s)

- **Scroll back up** to the top of the workspace.
- **Clicks:** In the **Advance Reservation** card:
  1. Type `EV-2026` into **Number Plate**.
  2. Set **Vehicle Type** to **EV**.
  3. Set **Arrival** to **In 15 demo minutes**.
  4. Click **Reserve Bay**.
- **Point out:**
  - The assigned EV bay on the canvas turns **cyan (`BOOKED`)** with a cyan LED — distinct from amber (`RESERVED` for cars already driving inside the lot) so ambient traffic cannot steal it.
  - The entry pass shows the unique entry code (`SPF-XXXX`), plate `EV-2026`, bay/zone, live demo-time countdown, and the **locked hourly rate** (`$6.00/hr · 1.00×`) with a 30-demo-minute estimate (`$3.00`).
- **What to say:** *"Booking locks both the bay and the rate before the driver arrives. Everything runs on demo time where 1 simulation second equals 1 parking minute."*

---

## 0:50 — Reserved Car Arrives & Parks (15s)

- **Click:** Switch playback speed to **`2×`** (or **`4×`**) so the 15-demo-minute countdown finishes quickly.
- **Point out:** When the countdown reaches zero, `EV-2026` spawns automatically at the entry gate, the guidance banner displays `[EV-2026]`, the bay transitions from cyan `BOOKED` to amber `RESERVED`, and A\* guides the car straight into its booked EV bay with `0` collisions.
- **What to say:** *"When the reservation is due, the vehicle enters automatically and follows A\* right to its held bay — even if the live mode is switched to Blind Cruise. Cancel and Simulate No-Show also release bays cleanly."*

---

## 1:05 — Dynamic Surge Pricing Past 80% Occupancy (15s)

- **Clicks:**
  1. Drag **Arrival Rate** to `100` (`Rush Hour`) and **Avg Stay Duration** to `35s`.
  2. Click **Rush Burst (+6)** 5–6 times spaced ~1 second apart until **Occupancy** passes `80%`.
  3. Scroll the sidebar to **Pricing & Revenue**.
- **Point out:**
  - The badge flips to **`Surge active · 1.50×`**.
  - **Standard** (`$6.00/hr`), **EV Charging** (`$9.00/hr`), and **Express** (`$10.50/hr`) all surge to `1.50×`.
  - **Accessible** stays **`$3.00/hr (1.00×)`** — Accessible bays never surge, and already-parked or previously booked cars keep their originally locked rates.
- **What to say:** *"Above 80% occupancy, dynamic pricing steps up to 1.50× across Standard, EV, and Express — while Accessible bays are strictly exempt and stay at $3.00/hr, and earlier arrivals keep their locked rates."*

---

## 1:20 — Exit Receipt & Live Revenue Telemetry (10s)

- **Point out:**
  - In **Pricing & Revenue**, show the prominent **latest receipt** (plate/car ID, bay, zone, demo minutes parked, locked hourly rate, multiplier, and cent-rounded fee with the 15-demo-minute minimum) and the **last 5 receipts** list below it.
  - In **Live Metrics** at the top of the sidebar, show **Total Revenue**, **Payments**, and **Average Fee (demo time)** updating live with `0` collisions.
- **Closing honest limitation line:** *"Reservations and pricing here are in-memory simulated demo features running at 1 simulation second = 1 parking minute with no backend or real payments; under extreme `arrivalRate = 100` saturation, two queued cars briefly exceeded 10s (`10.57s` max) before the deadlock watchdog recovered them with `0` collisions and no permanent deadlocks."*
