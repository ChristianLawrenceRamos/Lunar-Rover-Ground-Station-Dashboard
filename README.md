# Lunar Rover Ground Control

NASA-inspired web-based ground control station for remotely monitoring and commanding a simulated lunar rover.

## Features

- **Moon Map Navigation** — click a destination on the lunar surface; the rover plans a route and moves in 10-meter steps
- **Crater Avoidance** — grid-based pathfinding routes around hazard zones
- **Communications** — simulated command packets, acknowledgments, and latency
- **Rover Control** — manual commands, emergency stop, live telemetry
- **Mission Logging** — timestamped comms and navigation events

## Tech Stack

- React + TypeScript
- Vite
- Tailwind CSS

## Run Locally

```bash
npm install
npm run dev
```

Open the URL shown in the terminal (usually `http://localhost:5173`).

## Build

```bash
npm run build
npm run preview
```

## Project Structure

```
src/
├── App.tsx              # Main mission-control UI
├── logic/
│   └── roverSimulator.ts
└── index.css            # Mission-control styling

matlab/
├── Turret_Tracking_Sim_Matlab.m   # AE149 Case 2 turret tracking simulation
└── README.md                      # MATLAB setup and usage
```

## MATLAB Turret Tracking Simulation

This repository also includes an **AE149 Project 5, Case 2** MATLAB simulation for delayed turret tracking with quaternion analysis.

See [`matlab/README.md`](matlab/README.md) for setup and run instructions.

## License

MIT
