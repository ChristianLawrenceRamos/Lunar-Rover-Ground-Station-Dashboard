# AE149 Turret Tracking Simulation (MATLAB)

MATLAB simulation for **AE149 Project 5, Case 2**: delayed camera turret tracking with quaternion frame analysis.

## Overview

This script simulates a **stationary ground turret** tracking a moving 3D target along an inverted rose/flower flight path. The turret uses a **delayed camera measurement**, so the boresight does not point perfectly at the true target. Tracking is **rate-limited** by a maximum slew rate, and a **quaternion frame** is computed for attitude/orientation analysis.

## File

| File | Description |
|------|-------------|
| `Turret_Tracking_Sim_Matlab.m` | Single-file script (setup, simulation, dashboard, GIF export) |

## Frame Convention

```
R = [X Y Z]
Green = X = normal axis
Red   = Y = boresight / locked axis
Blue  = Z = slew / velocity-reference axis
```

## Dashboard Outputs

- Large POV / turret monitor display
- Perspective, top-down, and side views
- Bottom-row analysis plots (lock error, lag error, quaternions, Mach, orthogonality)
- Optional GIF export (`Case2_CombinedDashboard2.gif`)

## Requirements

- MATLAB (R2020b or newer recommended)
- No additional toolboxes required for basic execution

## How to Run

1. Open MATLAB.
2. Navigate to this folder:
   ```matlab
   cd('path/to/matlab')
   ```
3. Run the script:
   ```matlab
   Turret_Tracking_Sim_Matlab
   ```

The script will simulate the target path, compute tracking data, display the combined dashboard, and optionally save a GIF if `cfg.saveGIF` is enabled in the setup section.

## Key Configuration (in script)

Tune these in the `setupCase2()` function at the top of the file:

| Parameter | Purpose |
|-----------|---------|
| `cfg.tf`, `cfg.dt` | Simulation duration and timestep |
| `cfg.turretPosition` | Fixed turret location |
| `cfg.maxSlewRateDeg` | Maximum boresight slew rate |
| `cfg.roseN`, `cfg.roseA`, `cfg.pathTurns` | 3D rose/flower path shape |
| `cfg.latencyMean`, `cfg.latencyAmp` | Camera delay model |
| `cfg.saveGIF`, `cfg.gifFile` | GIF export settings |

## Related Project

The web-based **Lunar Rover Ground Control** simulator lives in the repository root. See the [main README](../README.md).
