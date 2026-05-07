import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  createPacket,
  distance,
  headingToTarget,
  INITIAL_ROVER_STATE,
  logLine,
  nextTelemetry,
  parseCommand,
  type RoverState,
} from './logic/roverSimulator'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
type RouteStep = { x: number; y: number; meter: number }
type Point = { x: number; y: number }
type Crater = { id: string; x: number; y: number; r: number }

const CRATERS: Crater[] = [
  // Slightly reduced crater density (3 large, 5 medium, ~8 small).
  { id: 'a', x: 35, y: 26, r: 14 }, // large
  { id: 'b', x: -40, y: 16, r: 12 }, // large
  { id: 'cL', x: 48, y: -20, r: 11 }, // large

  { id: 'dM', x: 12, y: -30, r: 10 }, // medium
  { id: 'eM', x: -18, y: -18, r: 9 }, // medium
  { id: 'fM', x: 58, y: 8, r: 8 }, // medium
  // removed 5 craters total to declutter map

  { id: 'iS', x: -8, y: 8, r: 7 }, // small
  { id: 'mS', x: -30, y: 35, r: 8 }, // small
]

// Navigation safety tuning: the planner must never enter the crater hazard zone.
const CRATER_HAZARD_MARGIN = 6
const GRID_CELL_SIZE_METERS = 2.5
const GRID_PENALTY_RANGE_METERS = 14
const GRID_NEAR_CRATER_PENALTY = 8

const lineIntersectsCircle = (p1: Point, p2: Point, center: Point, radius: number) => {
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  const fx = p1.x - center.x
  const fy = p1.y - center.y
  const a = dx * dx + dy * dy
  const b = 2 * (fx * dx + fy * dy)
  const c = fx * fx + fy * fy - radius * radius
  const disc = b * b - 4 * a * c
  if (disc < 0) return false
  const sq = Math.sqrt(disc)
  const t1 = (-b - sq) / (2 * a)
  const t2 = (-b + sq) / (2 * a)
  return (t1 >= 0 && t1 <= 1) || (t2 >= 0 && t2 <= 1)
}

const segmentIntersectionCount = (points: Point[], craters: Crater[], margin: number) => {
  let count = 0
  for (let i = 0; i < points.length - 1; i += 1) {
    for (const crater of craters) {
      if (lineIntersectsCircle(points[i], points[i + 1], crater, crater.r + margin)) count += 1
    }
  }
  return count
}

const ccw = (a: Point, b: Point, c: Point) => {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

const segmentsIntersect = (a: Point, b: Point, c: Point, d: Point) => {
  const ab_c = ccw(a, b, c)
  const ab_d = ccw(a, b, d)
  const cd_a = ccw(c, d, a)
  const cd_b = ccw(c, d, b)
  if (ab_c === 0 && ab_d === 0 && cd_a === 0 && cd_b === 0) return false // collinear/overlap is ignored for this UI planner
  return ab_c * ab_d <= 0 && cd_a * cd_b <= 0
}

const hasSelfCrossing = (points: Point[]) => {
  if (points.length < 4) return false
  for (let i = 0; i < points.length - 1; i += 1) {
    for (let j = i + 2; j < points.length - 1; j += 1) {
      // adjacent segments share endpoints; ignore
      if (Math.abs(i - j) <= 1) continue
      const a = points[i]
      const b = points[i + 1]
      const c = points[j]
      const d = points[j + 1]
      // Ignore intersection at shared endpoints (common in cleaned routes)
      if ((a.x === c.x && a.y === c.y) || (a.x === d.x && a.y === d.y) || (b.x === c.x && b.y === c.y) || (b.x === d.x && b.y === d.y)) continue
      if (segmentsIntersect(a, b, c, d)) return true
    }
  }
  return false
}

function App() {
  const [rover, setRover] = useState<RoverState>(INITIAL_ROVER_STATE)
  const [connected, setConnected] = useState(false)
  const [target, setTarget] = useState<{ x: number; y: number } | null>(null)
  const [routeSteps, setRouteSteps] = useState<RouteStep[]>([])
  const [routePoints, setRoutePoints] = useState<Point[]>([])
  const [routeAnimKey, setRouteAnimKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [packetSeq, setPacketSeq] = useState(42)
  const [packetText, setPacketText] = useState('No packet transmitted.')
  const [uplinkStatus, setUplinkStatus] = useState('IDLE')
  const [downlinkStatus, setDownlinkStatus] = useState('IDLE')
  const [ackStatus, setAckStatus] = useState('NONE')
  const [navPhase, setNavPhase] = useState('Awaiting target')
  const [progress, setProgress] = useState(0)
  const [etaSeconds, setEtaSeconds] = useState(0)
  const [stepIndex, setStepIndex] = useState(0)
  const [routeHasCraterAvoidance, setRouteHasCraterAvoidance] = useState(false)
  const [presentationMode] = useState(true)
  const [commandInput, setCommandInput] = useState('STATUS')

  const mapRef = useRef<HTMLDivElement | null>(null)
  const stopRequestedRef = useRef(false)
  const navRunIdRef = useRef(0)
  const mapPlanInFlightRef = useRef(false)

  const btnPrimary =
    'rounded-lg border border-cyan-200 bg-cyan-500/35 px-3 py-1.5 text-sm font-semibold text-cyan-50 transition hover:bg-cyan-400/45 hover:shadow-[0_0_14px_rgba(34,211,238,0.4)] disabled:cursor-not-allowed disabled:border-slate-500 disabled:bg-slate-600/45 disabled:text-slate-300'
  const btnSecondary =
    'rounded-lg border border-slate-300/50 bg-[#3b5f82] px-3 py-1.5 text-sm font-semibold text-slate-100 transition hover:bg-[#4a6f94] disabled:cursor-not-allowed disabled:opacity-50'
  const btnEmergency =
    'rounded-lg border border-red-200 bg-red-500/70 px-3 py-1.5 text-sm font-bold text-white transition hover:bg-red-500/80 hover:shadow-[0_0_20px_rgba(239,68,68,0.75)]'
  const panelClass = 'rounded-xl border border-cyan-300/35 bg-[#355c7d] shadow-[0_0_20px_rgba(56,189,248,0.16)]'

  const mapScale = 6
  const mapWidth = 980
  const mapHeight = 470
  const roverPx = { left: mapWidth / 2 + rover.x * mapScale, top: mapHeight / 2 - rover.y * mapScale }
  const targetPx = target ? { left: mapWidth / 2 + target.x * mapScale, top: mapHeight / 2 - target.y * mapScale } : null
  const activeStepTarget = busy ? routeSteps[Math.max(0, stepIndex - 1)] ?? null : null
  const routePathD = useMemo(() => {
    if (routePoints.length < 2) return ''
    const toPx = (p: Point) => ({ x: mapWidth / 2 + p.x * mapScale, y: mapHeight / 2 - p.y * mapScale })

    const buildPolylineD = () => {
      let d = `M ${toPx(routePoints[0]).x} ${toPx(routePoints[0]).y}`
      for (let i = 1; i < routePoints.length; i += 1) {
        const p = toPx(routePoints[i])
        d += ` L ${p.x} ${p.y}`
      }
      return d
    }
    return buildPolylineD()
  }, [routePoints])

  const addLog = (source: string, message: string) => {
    setRover((prev) => ({
      ...prev,
      missionLogs: [logLine(source, message), ...prev.missionLogs].slice(0, 120),
    }))
  }

  const routePreview = useMemo(() => {
    if (!target) return null
    const total = routeSteps.reduce((sum, s) => sum + s.meter, 0)
    const heading = headingToTarget({ x: rover.x, y: rover.y }, target)
    const steps = routeSteps.length
    const eta = Math.ceil(steps * 2.2)
    return { total: Number(total.toFixed(1)), heading: Number(heading.toFixed(1)), steps, eta }
  }, [rover.x, rover.y, target, routeSteps])

  useEffect(() => {
    const timer = setInterval(() => {
      setRover((prev) => ({ ...prev, ...nextTelemetry(prev, prev.mode === 'MOVING' || prev.mode === 'AUTO') }))
    }, 1400)
    return () => clearInterval(timer)
  }, [])

  const connectRover = () => {
    setConnected(true)
    setRover((prev) => ({ ...prev, connected: true, mode: prev.mode === 'STOPPED' ? 'IDLE' : prev.mode }))
    addLog('BASE', 'Rover link established')
  }

  const emergencyStop = () => {
    navRunIdRef.current += 1
    stopRequestedRef.current = true
    setBusy(false)
    setNavPhase('Emergency stop engaged')
    setRover((prev) => ({ ...prev, mode: 'STOPPED', currentCommand: 'EMERGENCY_STOP' }))
    addLog('BASE', 'Emergency stop command issued')
  }

  const cancelRoute = () => {
    navRunIdRef.current += 1
    stopRequestedRef.current = true
    setBusy(false)
    setStepIndex(0)
    setProgress(0)
    setEtaSeconds(0)
    setAckStatus('NONE')
    setUplinkStatus('IDLE')
    setDownlinkStatus('IDLE')
    setRouteHasCraterAvoidance(false)
    setRouteAnimKey((k) => k + 1)
    setRoutePoints([])
    setRouteSteps([])
    setTarget(null)
    setNavPhase('Route canceled')
    setRover((prev) => ({ ...prev, mode: prev.mode === 'STOPPED' ? 'IDLE' : prev.mode, currentCommand: 'NONE' }))
    addLog('BASE', 'Route canceled')
  }

  const setPacket = (command: string, value: number | null, unit: string | null = 'METERS') => {
    const nextSeq = packetSeq + 1
    setPacketSeq(nextSeq)
    const packet = createPacket(nextSeq, command, value, unit)
    setPacketText(
      `CMD_ID: ${packet.id}\nTX Command Packet\nCOMMAND: ${packet.command}\nVALUE: ${packet.value ?? 'N/A'}\nTIMESTAMP: ${packet.timestamp}\nCHECKSUM: ${packet.checksum}`,
    )
  }

  function buildCraterAwareRoute(start: Point, end: Point) {
    const hazardMargin = CRATER_HAZARD_MARGIN

    // Grid bounds are aligned to the same coordinate space used for the map overlay.
    const halfW = mapWidth / (2 * mapScale)
    const halfH = mapHeight / (2 * mapScale)
    const worldMinX = -halfW
    const worldMaxX = halfW
    const worldMinY = -halfH
    const worldMaxY = halfH

    const cellSize = GRID_CELL_SIZE_METERS
    const edgeStep = Math.max(0.75, cellSize / 3)

    const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
    const gridW = Math.floor((worldMaxX - worldMinX) / cellSize) + 1
    const gridH = Math.floor((worldMaxY - worldMinY) / cellSize) + 1
    const inBounds = (gx: number, gy: number) => gx >= 0 && gy >= 0 && gx < gridW && gy < gridH
    const idx = (gx: number, gy: number) => gy * gridW + gx

    const gridToWorld = (gx: number, gy: number): Point => {
      return {
        x: worldMinX + (gx + 0.5) * cellSize,
        y: worldMaxY - (gy + 0.5) * cellSize,
      }
    }

    const worldToGrid = (p: Point) => {
      const gx = clamp(Math.floor((p.x - worldMinX) / cellSize), 0, gridW - 1)
      const gy = clamp(Math.floor((worldMaxY - p.y) / cellSize), 0, gridH - 1)
      return { gx, gy }
    }

    const isHazardPoint = (p: Point) => CRATERS.some((crater) => distance(p, crater) <= crater.r + hazardMargin)

    // Precompute safety + proximity penalty at cell centers.
    const blocked = new Array<boolean>(gridW * gridH).fill(false)
    const nearPenalty = new Array<number>(gridW * gridH).fill(0)
    const cellCenter = new Array<Point>(gridW * gridH)

    for (let gy = 0; gy < gridH; gy += 1) {
      for (let gx = 0; gx < gridW; gx += 1) {
        const id = idx(gx, gy)
        const p = gridToWorld(gx, gy)
        cellCenter[id] = p

        const isBlocked = isHazardPoint(p)
        blocked[id] = isBlocked

        // Penalize cells that are close to crater hazard edges (but not blocked).
        let minSafetyDist = Infinity
        for (const crater of CRATERS) {
          const safetyDist = distance(p, crater) - (crater.r + hazardMargin)
          if (safetyDist < minSafetyDist) minSafetyDist = safetyDist
        }

        if (!isBlocked) {
          if (minSafetyDist < GRID_PENALTY_RANGE_METERS) {
            const t = 1 - clamp(minSafetyDist / GRID_PENALTY_RANGE_METERS, 0, 1)
            nearPenalty[id] = GRID_NEAR_CRATER_PENALTY * t * t
          }
        }
      }
    }

    const edgeIsSafeWorld = (a: Point, b: Point) => {
      const dist = distance(a, b)
      const steps = Math.max(2, Math.ceil(dist / edgeStep))
      for (let i = 0; i <= steps; i += 1) {
        const t = i / steps
        const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
        if (isHazardPoint(p)) return false
      }
      return true
    }

    const findNearestSafe = (startCell: { gx: number; gy: number }) => {
      const startId = idx(startCell.gx, startCell.gy)
      if (!blocked[startId]) return startCell
      const maxR = Math.max(gridW, gridH)
      for (let r = 1; r <= maxR; r += 1) {
        for (let dy = -r; dy <= r; dy += 1) {
          for (let dx = -r; dx <= r; dx += 1) {
            const gx = startCell.gx + dx
            const gy = startCell.gy + dy
            if (!inBounds(gx, gy)) continue
            if (dx * dx + dy * dy > r * r) continue
            const id = idx(gx, gy)
            if (!blocked[id]) return { gx, gy }
          }
        }
      }
      return startCell
    }

    class MinHeap {
      private data: Array<{ key: string; f: number; g: number; gx: number; gy: number }> = []
      push(item: { key: string; f: number; g: number; gx: number; gy: number }) {
        this.data.push(item)
        this.data.sort((a, b) => a.f - b.f)
      }
      pop() {
        return this.data.shift() || null
      }
      get size() {
        return this.data.length
      }
    }

    const startCell0 = worldToGrid(start)
    const endCell = worldToGrid(end)

    const startCell = findNearestSafe(startCell0)
    const startId = idx(startCell.gx, startCell.gy)
    const endId = idx(endCell.gx, endCell.gy)

    // If we can't find a safe starting cell, navigation can't proceed.
    if (blocked[startId]) return null

    // If the destination cell center is blocked, there is no safe route for navigation.
    if (blocked[endId]) return null

    const directBlocked = CRATERS.some((crater) => lineIntersectsCircle(start, end, crater, crater.r + hazardMargin))

    const heuristic = (gx: number, gy: number) => Math.hypot(gx - endCell.gx, gy - endCell.gy)

    const cameFrom = new Map<string, string>()
    const gScore = new Map<string, number>()

    const startKey = `${startCell.gx},${startCell.gy}`
    const endKey = `${endCell.gx},${endCell.gy}`
    gScore.set(startKey, 0)

    const open = new MinHeap()
    open.push({ key: startKey, f: heuristic(startCell.gx, startCell.gy), g: 0, gx: startCell.gx, gy: startCell.gy })

    const neighbors8: Array<{ dx: number; dy: number; move: number }> = [
      { dx: 1, dy: 0, move: 1 },
      { dx: -1, dy: 0, move: 1 },
      { dx: 0, dy: 1, move: 1 },
      { dx: 0, dy: -1, move: 1 },
      { dx: 1, dy: 1, move: Math.SQRT2 },
      { dx: 1, dy: -1, move: Math.SQRT2 },
      { dx: -1, dy: 1, move: Math.SQRT2 },
      { dx: -1, dy: -1, move: Math.SQRT2 },
    ]

    const maxExpansions = gridW * gridH * 6
    let expansions = 0
    let reached = false

    while (open.size > 0 && expansions < maxExpansions) {
      const current = open.pop()
      if (!current) break
      expansions += 1

      if (`${current.gx},${current.gy}` === endKey) {
        reached = true
        break
      }

      const curId = idx(current.gx, current.gy)
      const curG = gScore.get(current.key) ?? Number.POSITIVE_INFINITY

      for (const n of neighbors8) {
        const nx = current.gx + n.dx
        const ny = current.gy + n.dy
        if (!inBounds(nx, ny)) continue
        if (n.dx !== 0 && n.dy !== 0) {
          // Prevent corner cutting between two blocked cells.
          if (blocked[idx(current.gx + n.dx, current.gy)] || blocked[idx(current.gx, current.gy + n.dy)]) continue
        }

        const nid = idx(nx, ny)
        if (blocked[nid]) continue

        const a = cellCenter[curId]
        const b = cellCenter[nid]

        if (!edgeIsSafeWorld(a, b)) continue

        const tentativeG = curG + n.move + nearPenalty[nid]
        const nKey = `${nx},${ny}`

        const prevG = gScore.get(nKey)
        if (prevG === undefined || tentativeG < prevG) {
          cameFrom.set(nKey, current.key)
          gScore.set(nKey, tentativeG)
          const f = tentativeG + heuristic(nx, ny)
          open.push({ key: nKey, f, g: tentativeG, gx: nx, gy: ny })
        }
      }
    }

    // If A* cannot find a path, fall back to a single detour waypoint around the
    // first intersecting crater (still hazard-validated) so the UI doesn't go blank.
    if (!reached) {
      const firstCrater = CRATERS.find((crater) =>
        lineIntersectsCircle(start, end, crater, crater.r + hazardMargin),
      )
      if (!firstCrater) return null

      const r = firstCrater.r + hazardMargin + 3
      const perpDetourCandidates: Point[] = []

      // Try multiple angular candidates around the crater.
      const steps = 12
      for (let k = 0; k < steps; k += 1) {
        const ang = (Math.PI * 2 * k) / steps
        perpDetourCandidates.push({
          x: Number((firstCrater.x + r * Math.cos(ang)).toFixed(1)),
          y: Number((firstCrater.y + r * Math.sin(ang)).toFixed(1)),
        })
      }

      const isPointSafe = (p: Point) => !isHazardPoint(p)
      const edgeSafe = (a: Point, b: Point) => edgeIsSafeWorld(a, b)

      // Choose the candidate that yields the shortest safe polyline.
      let best: Point[] | null = null
      let bestLen = Infinity
      for (const cand of perpDetourCandidates) {
        if (!isPointSafe(cand)) continue
        if (!edgeSafe(start, cand) || !edgeSafe(cand, end)) continue
        const len = distance(start, cand) + distance(cand, end)
        if (len < bestLen) {
          bestLen = len
          best = [start, cand, end]
        }
      }

      if (!best) return null
      return { points: best, hasAvoidance: true }
    }

    // Reconstruct the grid path (world coordinates at cell centers).
    const cells: Array<{ gx: number; gy: number }> = []
    let cursorKey = endKey
    while (true) {
      const [gxStr, gyStr] = cursorKey.split(',')
      const gx = Number(gxStr)
      const gy = Number(gyStr)
      cells.push({ gx, gy })
      if (cursorKey === startKey) break
      const prev = cameFrom.get(cursorKey)
      if (!prev) break
      cursorKey = prev
    }
    cells.reverse()
    let pathPoints = cells.map(({ gx, gy }) => gridToWorld(gx, gy))

    // Snap the A* grid endpoints to the exact rover/target coordinates so
    // the planned route visually "connects" to the markers.
    if (pathPoints.length > 0) {
      const first = pathPoints[0]
      const last = pathPoints[pathPoints.length - 1]
      if (edgeIsSafeWorld(start, first)) pathPoints[0] = start
      if (edgeIsSafeWorld(last, end)) pathPoints[pathPoints.length - 1] = end
    }

    // Line-of-sight simplification to remove grid zig-zags.
    const simplify = () => {
      if (pathPoints.length <= 2) return pathPoints
      const simplified: Point[] = [pathPoints[0]]
      let i = 0
      while (i < pathPoints.length - 1) {
        let j = pathPoints.length - 1
        while (j > i + 1) {
          if (edgeIsSafeWorld(pathPoints[i], pathPoints[j])) break
          j -= 1
        }
        simplified.push(pathPoints[j])
        i = j
      }
      return simplified
    }

    pathPoints = simplify()

    // Final guards: no self-crossing, and no hazard intersection on simplified chords.
    if (hasSelfCrossing(pathPoints) || segmentIntersectionCount(pathPoints, CRATERS, hazardMargin) > 0) {
      // Fall back to the raw (denser) safe grid path rather than returning a potentially unsafe simplified one.
      pathPoints = cells.map(({ gx, gy }) => gridToWorld(gx, gy))
    }

    const cleanupWaypointsMinDist = (points: Point[], minDist: number) => {
      if (points.length <= 2) return points
      const compact: Point[] = [points[0]]
      for (let i = 1; i < points.length; i += 1) {
        const prev = compact[compact.length - 1]
        if (distance(prev, points[i]) >= minDist) compact.push(points[i])
      }
      if (compact[compact.length - 1] !== points[points.length - 1]) compact.push(points[points.length - 1])

      const cleaned: Point[] = [compact[0]]
      for (let i = 1; i < compact.length - 1; i += 1) {
        const a = cleaned[cleaned.length - 1]
        const b = compact[i]
        const c = compact[i + 1]
        const abx = b.x - a.x
        const aby = b.y - a.y
        const bcx = c.x - b.x
        const bcy = c.y - b.y
        const cross = Math.abs(abx * bcy - aby * bcx)
        const dot = abx * bcx + aby * bcy
        if (cross < 4 && dot > 0) continue
        cleaned.push(b)
      }
      cleaned.push(compact[compact.length - 1])
      return cleaned
    }

    // Keep more waypoints than the generic cleanup so routeSteps + drawn path
    // don't collapse to an invisible or too-short route.
    const cleaned = cleanupWaypointsMinDist(pathPoints, 2)
    const hasAvoidance = directBlocked || cleaned.length > 2
    return { points: cleaned, hasAvoidance }
  }

  const buildStepsFromPoints = (points: Point[]): RouteStep[] => {
    const steps: RouteStep[] = []
    for (let seg = 0; seg < points.length - 1; seg += 1) {
      let cx = points[seg].x
      let cy = points[seg].y
      const toX = points[seg + 1].x
      const toY = points[seg + 1].y
      while (distance({ x: cx, y: cy }, { x: toX, y: toY }) > 0.05) {
        const remain = distance({ x: cx, y: cy }, { x: toX, y: toY })
        const step = Math.min(10, remain)
        const heading = headingToTarget({ x: cx, y: cy }, { x: toX, y: toY })
        const rad = (heading * Math.PI) / 180
        cx = Number((cx + Math.cos(rad) * step).toFixed(1))
        cy = Number((cy + Math.sin(rad) * step).toFixed(1))
        steps.push({ x: cx, y: cy, meter: Number(step.toFixed(1)) })
      }
    }
    return steps
  }

  // Generate a visually smooth (but safety-validated) route curve so the rover
  // can follow the same shape instead of only taking sharp waypoint turns.
  const smoothRoutePoints = (points: Point[]): Point[] => {
    if (points.length < 3) return points

    const hazardBuffer = CRATER_HAZARD_MARGIN
    const isWorldSafe = (p: Point) => CRATERS.every((crater) => distance(p, crater) > crater.r + hazardBuffer)

    const catmullRom = (p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point => {
      const t2 = t * t
      const t3 = t2 * t
      return {
        x:
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y:
          0.5 *
          (2 * p1.y +
            (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      }
    }

    const sampleStep = 0.08
    const n = points.length
    const spline: Point[] = []

    for (let i = 0; i < n - 1; i += 1) {
      const p0 = i - 1 >= 0 ? points[i - 1] : points[i]
      const p1 = points[i]
      const p2 = points[i + 1]
      const p3 = i + 2 < n ? points[i + 2] : points[i + 1]

      for (let k = 0; k <= 1.00001; k += sampleStep) {
        const t = Math.min(1, k)
        if (i > 0 && t === 0) continue
        spline.push(catmullRom(p0, p1, p2, p3, t))
      }
    }

    // Safety validation: if the curve would enter any hazard zone, keep the raw safe polyline.
    for (const p of spline) {
      if (!isWorldSafe(p)) return points
    }

    // Reduce to a manageable number of waypoints while preserving curvature.
    const minDist = 1.5
    const reduced: Point[] = [spline[0]]
    for (let i = 1; i < spline.length; i += 1) {
      if (distance(reduced[reduced.length - 1], spline[i]) >= minDist) reduced.push(spline[i])
    }
    if (distance(reduced[reduced.length - 1], spline[spline.length - 1]) > minDist) reduced.push(spline[spline.length - 1])

    // Final safety validation for the *actual* rover polyline (chords between reduced points).
    const intersectsHazards = segmentIntersectionCount(reduced, CRATERS, CRATER_HAZARD_MARGIN) > 0
    if (intersectsHazards || hasSelfCrossing(reduced)) return points

    return reduced
  }

  const handleMapClick = (event: MouseEvent<HTMLDivElement>) => {
    const node = mapRef.current
    if (!node) return
    if (mapPlanInFlightRef.current) return
    mapPlanInFlightRef.current = true
    if (busy) cancelRoute()
    try {
      const rect = node.getBoundingClientRect()
      const wx = Number(((event.clientX - rect.left - mapWidth / 2) / mapScale).toFixed(1))
      const wy = Number(((mapHeight / 2 - (event.clientY - rect.top)) / mapScale).toFixed(1))
      if (!Number.isFinite(wx) || !Number.isFinite(wy)) return

      const tx = Math.round(wx / 10) * 10
      const ty = Math.round(wy / 10) * 10

      // Always reset previous route/animation before recalculating.
      setRouteHasCraterAvoidance(false)
      setRouteAnimKey((k) => k + 1)
      setRoutePoints([])
      setRouteSteps([])
      setStepIndex(0)
      setProgress(0)
      setEtaSeconds(0)
      setNavPhase('Planning route')

      const dest = { x: tx, y: ty }
      const insideHazard = CRATERS.some((crater) => distance(dest, crater) <= crater.r + CRATER_HAZARD_MARGIN)

      setTarget(dest)

      if (insideHazard) {
        setNavPhase('Destination inside hazard zone')
        addLog('NAV', `Destination rejected (hazard) X=${tx}, Y=${ty}`)
        return
      }

      const planned = buildCraterAwareRoute({ x: rover.x, y: rover.y }, dest)
      if (!planned || planned.points.length < 2) {
        setNavPhase('No safe route found')
        setRouteHasCraterAvoidance(false)
        setRoutePoints([])
        setRouteSteps([])
        return
      }

      setRouteHasCraterAvoidance(planned.hasAvoidance)
      const smooth = smoothRoutePoints(planned.points)
      setRoutePoints(smooth)
      setRouteSteps(buildStepsFromPoints(smooth))
      setNavPhase(!connected ? 'Connect rover to begin navigation' : planned.hasAvoidance ? 'Avoiding crater' : 'Ready to start')
      addLog('NAV', `Destination selected X=${tx}, Y=${ty}`)
    } catch {
      setNavPhase('No safe route found')
      setRouteHasCraterAvoidance(false)
      setRoutePoints([])
      setRouteSteps([])
    } finally {
      // Allow subsequent clicks (including rapid double-clicks) without crashing.
      mapPlanInFlightRef.current = false
    }
  }

  const runManual = async (command: string) => {
    if (!connected || busy) return
    const parsed = parseCommand(command)
    if (parsed.type === 'INVALID') return
    setPacket(parsed.type, parsed.value, parsed.unit)
    setUplinkStatus('TX Command Packet')
    setDownlinkStatus('Awaiting Telemetry')
    setNavPhase('Sending command packet')
    addLog('BASE', `Sending ${parsed.type} packet`)
    await sleep(rover.commLatencyMs)
    setAckStatus('ACK Received')
    setDownlinkStatus('RX Telemetry Packet')
    addLog('ROVER', 'ACK received')

    if (parsed.type === 'TURN_LEFT' || parsed.type === 'TURN_RIGHT') {
      const delta = (parsed.value ?? 0) * (parsed.type === 'TURN_LEFT' ? -1 : 1)
      setRover((prev) => ({ ...prev, heading: ((prev.heading + delta) % 360 + 360) % 360 }))
      addLog('ROVER', 'Rotating heading')
    } else if (parsed.type === 'MOVE_FORWARD' || parsed.type === 'MOVE_BACKWARD') {
      const d = Math.min(10, Math.max(0, parsed.value ?? 0)) * (parsed.type === 'MOVE_FORWARD' ? 1 : -1)
      const rad = (rover.heading * Math.PI) / 180
      const nx = Number((rover.x + Math.cos(rad) * d).toFixed(1))
      const ny = Number((rover.y + Math.sin(rad) * d).toFixed(1))
      setRover((prev) => ({ ...prev, x: nx, y: ny, pathHistory: [...prev.pathHistory, { x: nx, y: ny }] }))
      addLog('TELEMETRY', `X:${nx} Y:${ny}`)
    } else if (parsed.type === 'STOP') {
      emergencyStop()
    } else if (parsed.type === 'STATUS') {
      addLog('TELEMETRY', `X:${rover.x.toFixed(1)} Y:${rover.y.toFixed(1)} H:${rover.heading.toFixed(1)}`)
    }

    setUplinkStatus('IDLE')
    setDownlinkStatus('IDLE')
  }

  const navigateToTarget = async () => {
    if (!connected || !target || routeSteps.length === 0 || busy) return
    const runId = navRunIdRef.current + 1
    navRunIdRef.current = runId
    stopRequestedRef.current = false
    setBusy(true)
    setRover((prev) => ({ ...prev, mode: 'AUTO', currentCommand: 'NAVIGATE_TO_TARGET' }))
    setStepIndex(0)
    setProgress(0)
    setEtaSeconds(routePreview?.eta ?? 0)

    setNavPhase('Calculating route')
    addLog('BASE', 'Calculating route...')
    await sleep(450)
    if (runId !== navRunIdRef.current) return
    if (routeHasCraterAvoidance) {
      setNavPhase('Avoiding crater')
      addLog('NAV', 'Avoiding crater')
      await sleep(250)
      if (runId !== navRunIdRef.current) return
    }

    let lastX = rover.x
    let lastY = rover.y

    for (let i = 0; i < routeSteps.length; i += 1) {
      if (runId !== navRunIdRef.current) return
      if (stopRequestedRef.current) break
      const wp = routeSteps[i]
      const heading = headingToTarget({ x: lastX, y: lastY }, { x: wp.x, y: wp.y })
      setStepIndex(i + 1)
      setNavPhase(`Moving to waypoint ${i + 1}`)
      setRover((prev) => ({ ...prev, heading }))
      addLog('ROVER', 'Rotating heading')
      await sleep(260)
      if (runId !== navRunIdRef.current) return

      setPacket('MOVE_FORWARD', wp.meter)
      setUplinkStatus('TX Command Packet')
      setNavPhase('Sending command packet')
      addLog('BASE', 'Sending NAV packet')
      await sleep(rover.commLatencyMs)
      if (runId !== navRunIdRef.current) return

      setUplinkStatus('IDLE')
      setDownlinkStatus('ACK Received')
      setAckStatus('ACK Received')
      setNavPhase('Rover ACK received')
      addLog('ROVER', 'ACK received')
      await sleep(180)
      if (runId !== navRunIdRef.current) return

      setNavPhase(`Moving to waypoint ${i + 1}`)
      addLog('ROVER', `Moving ${wp.meter.toFixed(1)}m`)
      const moveTicks = 8
      for (let t = 1; t <= moveTicks; t += 1) {
        if (stopRequestedRef.current) break
        const k = t / moveTicks
        const eased = 1 - (1 - k) * (1 - k)
        const nx = Number((lastX + (wp.x - lastX) * eased).toFixed(2))
        const ny = Number((lastY + (wp.y - lastY) * eased).toFixed(2))
        setRover((prev) => ({ ...prev, x: nx, y: ny, ...nextTelemetry(prev, true) }))
        await sleep(90)
        if (runId !== navRunIdRef.current) return
      }

      lastX = wp.x
      lastY = wp.y
      setRover((prev) => ({ ...prev, x: wp.x, y: wp.y, pathHistory: [...prev.pathHistory, { x: wp.x, y: wp.y }] }))
      setDownlinkStatus('RX Telemetry Packet')
      addLog('TELEMETRY', `X:${wp.x} Y:${wp.y}`)
      setProgress(Math.round(((i + 1) / routeSteps.length) * 100))
      setEtaSeconds(Math.max(0, (routePreview?.eta ?? 0) - Math.round(((i + 1) / routeSteps.length) * (routePreview?.eta ?? 0))))
      setNavPhase('Telemetry received')
      await sleep(220)
      if (runId !== navRunIdRef.current) return
      setDownlinkStatus('IDLE')
    }

    if (runId !== navRunIdRef.current) return
    if (!stopRequestedRef.current) {
      setNavPhase('Destination reached')
      addLog('ROVER', 'Destination reached')
      setRover((prev) => ({ ...prev, mode: 'IDLE' }))
    }
    setBusy(false)
  }

  return (
    <main className="min-h-screen bg-gradient-to-b from-[#27496d] via-[#1e3a5f] to-slate-700 text-slate-100">
      <div className="mx-auto max-w-[1500px] space-y-2.5 p-2.5 md:p-3">
        <header className="grid items-center gap-1.5 rounded-xl border border-cyan-300/40 bg-[#355c7d] p-2.5 shadow-[0_0_24px_rgba(56,189,248,0.2)] md:grid-cols-[1.45fr_repeat(4,1fr)_190px]">
          <h1 className="text-base font-semibold tracking-wide text-cyan-100 md:text-lg">Lunar Rover Ground Control</h1>
          <p className="rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1 text-[12px] font-mono text-slate-100">Connection: <span className={connected ? 'text-green-300' : 'text-orange-300'}>{connected ? 'ONLINE' : 'OFFLINE'}</span></p>
          <p className="rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1 text-[12px] font-mono text-slate-100">Mode: {rover.mode}</p>
          <p className="rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1 text-[12px] font-mono text-slate-100">Battery: {rover.battery.toFixed(1)}%</p>
          <p className="rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1 text-[12px] font-mono text-slate-100">Signal: {rover.signalStrength.toFixed(1)}%</p>
          <button className={btnEmergency} onClick={emergencyStop}>EMERGENCY STOP</button>
        </header>

        <section className={`relative p-2.5 ${panelClass}`}>
          <div
            ref={mapRef}
            className="moon-surface relative mx-auto cursor-crosshair overflow-hidden rounded-xl border border-cyan-300/50 shadow-[inset_0_0_24px_rgba(56,189,248,0.28)]"
            style={{ width: mapWidth, height: mapHeight, maxWidth: '100%', minHeight: 360 }}
            onClick={handleMapClick}
          >
            <div className="scanline-overlay pointer-events-none absolute inset-0" />
            <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgba(56,189,248,0.22)_1px,transparent_1px),linear-gradient(to_bottom,rgba(56,189,248,0.22)_1px,transparent_1px)] bg-[size:40px_40px]" />
            <div className="absolute h-24 w-24 -translate-x-1/2 -translate-y-1/2 rounded-full border border-cyan-200/80 rover-radius" style={{ left: roverPx.left, top: roverPx.top }} />

            <svg className="pointer-events-none absolute inset-0 h-full w-full">
              <circle
                cx={roverPx.left}
                cy={roverPx.top}
                r={10 * mapScale}
                fill="none"
                stroke="rgba(56,189,248,0.35)"
                strokeWidth="2"
                strokeDasharray="4 7"
              />
            </svg>

            {CRATERS.map((crater) => {
              const hazardR = crater.r + CRATER_HAZARD_MARGIN
              return (
                <div key={`${crater.id}-rings`}>
                  <div
                    className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-red-400/18 bg-red-900/0 shadow-[0_0_18px_rgba(239,68,68,0.18)]"
                    style={{
                      left: mapWidth / 2 + crater.x * mapScale,
                      top: mapHeight / 2 - crater.y * mapScale,
                      width: hazardR * 2 * mapScale,
                      height: hazardR * 2 * mapScale,
                      borderStyle: 'dashed',
                    }}
                  />
                  <div
                    className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-red-400/55 bg-red-900/22 shadow-[inset_0_0_18px_rgba(127,29,29,0.48)]"
                    style={{
                      left: mapWidth / 2 + crater.x * mapScale,
                      top: mapHeight / 2 - crater.y * mapScale,
                      width: crater.r * 2 * mapScale,
                      height: crater.r * 2 * mapScale,
                    }}
                  >
                    <div className="absolute inset-[18%] rounded-full border border-red-300/40 bg-red-900/15" />
                  </div>
                </div>
              )
            })}

            {routePoints.length > 1 && (
              <svg className="absolute inset-0 h-full w-full">
                <path
                  d={routePathD}
                  fill="none"
                  stroke="rgba(250,204,21,0.96)"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  key={routeAnimKey}
                  className="planned-route-glow route-draw"
                />
              </svg>
            )}

            {routeSteps.map((step, idx) => (
              <div key={`${step.x}-${step.y}-${idx}`} className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-yellow-100 bg-yellow-300 waypoint-glow" style={{ left: mapWidth / 2 + step.x * mapScale, top: mapHeight / 2 - step.y * mapScale }} />
            ))}

            {rover.pathHistory.length > 1 && (
              <svg className="absolute inset-0 h-full w-full">
                <polyline
                  points={rover.pathHistory.map((p) => `${mapWidth / 2 + p.x * mapScale},${mapHeight / 2 - p.y * mapScale}`).join(' ')}
                  fill="none"
                  stroke="rgba(59,130,246,0.65)"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="completed-route-glow"
                />
              </svg>
            )}

            {activeStepTarget && (
              <svg className="absolute inset-0 h-full w-full">
                <line
                  x1={roverPx.left}
                  y1={roverPx.top}
                  x2={mapWidth / 2 + activeStepTarget.x * mapScale}
                  y2={mapHeight / 2 - activeStepTarget.y * mapScale}
                  stroke="rgba(255,255,255,0.98)"
                  strokeWidth="3"
                  strokeDasharray="6 6"
                  className="active-segment-glow"
                />
              </svg>
            )}

            <div className="absolute -translate-x-1/2 -translate-y-1/2 transition-all duration-200 ease-out" style={{ left: roverPx.left, top: roverPx.top }}>
              <div className="relative h-14 w-14">
                <div className="absolute inset-0 rounded-full bg-cyan-300/20 rover-ping" />
                <div className="absolute inset-[10px] rounded-full border border-cyan-100/80 bg-cyan-500/90 shadow-[0_0_20px_rgba(34,211,238,0.9)]" />
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-lg">🚙</div>
                <div className="absolute left-1/2 top-1/2 h-6 w-[2px] -translate-x-1/2 -translate-y-[125%] bg-white" style={{ transform: `translate(-50%, -125%) rotate(${rover.heading}deg)`, transformOrigin: '50% 100%' }} />
              </div>
            </div>

            {targetPx && <div className="target-pulse absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-amber-100 bg-amber-500/90 shadow-[0_0_20px_rgba(251,191,36,0.95)]" style={{ left: targetPx.left, top: targetPx.top }} />}
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5 text-[12px] font-mono text-slate-100">
            <span className="rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1 text-slate-100">Rover: X={rover.x.toFixed(1)}m, Y={rover.y.toFixed(1)}m</span>
            <span className="rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1 text-slate-100">Destination: {target ? `X=${target.x.toFixed(1)}m, Y=${target.y.toFixed(1)}m` : 'Not selected'}</span>
          </div>
        </section>

        <section className="grid gap-2.5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className={`rounded-2xl p-3 ${panelClass}`}>
            <h2 className="mb-2 text-sm font-semibold tracking-wide text-cyan-100">Navigation Card</h2>
            <div className="grid gap-1.5 text-sm md:grid-cols-3">
              <p className="rounded-lg border border-slate-300/30 bg-[#3b5f82] px-2.5 py-1.5 font-mono text-slate-100">Destination: {target ? `${target.x}, ${target.y}` : '--'}</p>
              <p className="rounded-lg border border-slate-300/30 bg-[#3b5f82] px-2.5 py-1.5 font-mono text-slate-100">Distance: {routePreview?.total ?? 0} m</p>
              <p className="rounded-lg border border-slate-300/30 bg-[#3b5f82] px-2.5 py-1.5 font-mono text-slate-100">ETA: {etaSeconds}s</p>
              <p className="rounded-lg border border-slate-300/30 bg-[#3b5f82] px-2.5 py-1.5 font-mono text-slate-100">10m Steps: {routePreview?.steps ?? 0}</p>
              <p className="rounded-lg border border-slate-300/30 bg-[#3b5f82] px-2.5 py-1.5 font-mono text-slate-100">Step: {stepIndex}/{routePreview?.steps ?? 0}</p>
              <p className="rounded-lg border border-slate-300/30 bg-[#3b5f82] px-2.5 py-1.5 font-mono text-slate-100">Status: {navPhase}</p>
              <p className="rounded-lg border border-slate-300/30 bg-[#3b5f82] px-2.5 py-1.5 font-mono text-slate-100">Crater Avoidance: {routeHasCraterAvoidance ? 'ACTIVE' : 'CLEAR PATH'}</p>
            </div>

            <div className="mt-2 h-2 w-full rounded-full bg-slate-600/80">
              <div className="h-full rounded-full bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.6)] transition-all duration-300" style={{ width: `${progress}%` }} />
            </div>

            <div className="mt-2.5 grid gap-2 md:grid-cols-4">
              <button className={btnPrimary} onClick={connectRover}>Connect Rover</button>
              <button className={`${btnPrimary} text-base`} disabled={!target || busy || !connected || routeSteps.length === 0} onClick={() => void navigateToTarget()}>Navigate to Target</button>
              <button className={btnSecondary} onClick={() => cancelRoute()}>Cancel Route</button>
              <button className={btnEmergency} onClick={emergencyStop}>Emergency Stop</button>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className={`p-2.5 ${panelClass}`}>
              <h3 className="mb-1.5 text-sm font-semibold text-cyan-100">Communications</h3>
              <div className="space-y-1 text-[12px] font-mono text-slate-100">
                <p className="flex items-center justify-between rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1"><span className="text-slate-200">Uplink</span><span className="flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${uplinkStatus === 'IDLE' ? 'bg-slate-400' : 'bg-cyan-200 shadow-[0_0_8px_rgba(34,211,238,0.95)]'}`} />{uplinkStatus}</span></p>
                <p className="flex items-center justify-between rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1"><span className="text-slate-200">Downlink</span><span className="flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${downlinkStatus === 'IDLE' ? 'bg-slate-400' : 'bg-green-300 shadow-[0_0_8px_rgba(134,239,172,0.95)]'}`} />{downlinkStatus}</span></p>
                <p className="flex items-center justify-between rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1"><span className="text-slate-200">ACK</span><span className="text-amber-100">{ackStatus}</span></p>
                <p className="flex items-center justify-between rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1"><span className="text-slate-200">Signal</span><span>{rover.signalStrength.toFixed(1)}%</span></p>
                <p className="flex items-center justify-between rounded-md border border-slate-300/30 bg-[#3b5f82] px-2 py-1"><span className="text-slate-200">Latency</span><span>{rover.commLatencyMs} ms</span></p>
              </div>
              <pre className="mt-1.5 max-h-24 overflow-auto rounded-md border border-amber-500/60 bg-[#27496d]/90 p-2 text-[11px] leading-relaxed text-amber-100">{packetText}</pre>
            </div>

            <button className={`${btnSecondary} w-full`} onClick={() => setManualOpen((v) => !v)}>
              {manualOpen ? 'Hide Manual Control' : 'Show Manual Control'}
            </button>
            {manualOpen && (
              <div className={`p-2.5 ${panelClass}`}>
                <h3 className="mb-1.5 text-sm font-semibold text-cyan-100">Manual Control</h3>
                <div className="mb-1.5 grid grid-cols-2 gap-1.5">
                  <button className={`${btnPrimary} px-2 py-1 text-xs`} onClick={() => void runManual('MOVE FORWARD 10')}>Forward 10 m</button>
                  <button className={`${btnPrimary} px-2 py-1 text-xs`} onClick={() => void runManual('MOVE BACKWARD 10')}>Backward 10 m</button>
                  <button className={`${btnPrimary} px-2 py-1 text-xs`} onClick={() => void runManual('TURN LEFT 90')}>Turn Left 90 deg</button>
                  <button className={`${btnPrimary} px-2 py-1 text-xs`} onClick={() => void runManual('TURN RIGHT 90')}>Turn Right 90 deg</button>
                </div>
                <button className={`${btnEmergency} w-full px-2 py-1 text-xs`} onClick={() => void runManual('STOP')}>Stop</button>
                <input value={commandInput} onChange={(e) => setCommandInput(e.target.value)} className="mt-1.5 w-full rounded-md border border-slate-300/40 bg-[#27496d]/90 p-2 text-xs font-mono text-cyan-50 outline-none focus:border-cyan-300" />
                <button className={`${btnPrimary} mt-1.5 w-full px-2 py-1 text-xs`} onClick={() => void runManual(commandInput)}>Send Custom</button>
              </div>
            )}

            {presentationMode && (
              <div className="terminal-log rounded-xl border border-slate-600/80 p-2 font-mono text-[12px] shadow-[inset_0_0_24px_rgba(34,211,238,0.08)]">
                {rover.missionLogs.slice(0, 10).map((line, idx) => (
                  <p key={`${line}-${idx}`} className="text-cyan-100">{line.replace(':', ' ->')}</p>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  )
}

export default App
