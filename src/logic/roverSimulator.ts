export type RoverMode = 'IDLE' | 'MOVING' | 'AUTO' | 'STOPPED'

export interface RoverState {
  connected: boolean
  mode: RoverMode
  battery: number
  signalStrength: number
  temperature: number
  x: number
  y: number
  heading: number
  currentCommand: string
  lastCommand: string
  commandHistory: string[]
  missionLogs: string[]
  pathHistory: Array<{ x: number; y: number }>
  commLatencyMs: number
  lastAck: string
}

export interface CommandPacket {
  id: string
  command: string
  value: number | null
  unit: string | null
  timestamp: string
  checksum: 'OK'
}

export const INITIAL_ROVER_STATE: RoverState = {
  connected: false,
  mode: 'IDLE',
  battery: 100,
  signalStrength: 98,
  temperature: 24,
  x: 0,
  y: 0,
  heading: 0,
  currentCommand: 'NONE',
  lastCommand: 'NONE',
  commandHistory: [],
  missionLogs: [],
  pathHistory: [{ x: 0, y: 0 }],
  commLatencyMs: 350,
  lastAck: 'NONE',
}

export function formatTime(): string {
  const date = new Date()
  return date.toTimeString().slice(0, 8)
}

export function logLine(source: string, message: string): string {
  return `[${formatTime()}] ${source}: ${message}`
}

export function normalizeHeading(angle: number): number {
  let next = angle % 360
  if (next < 0) next += 360
  return Number(next.toFixed(1))
}

export function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

export function headingToTarget(a: { x: number; y: number }, b: { x: number; y: number }) {
  const degrees = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  return normalizeHeading(degrees)
}

export function createPacket(
  sequence: number,
  command: string,
  value: number | null,
  unit: string | null,
): CommandPacket {
  return {
    id: String(sequence).padStart(4, '0'),
    command,
    value,
    unit,
    timestamp: formatTime(),
    checksum: 'OK',
  }
}

export function nextTelemetry(state: RoverState, moving: boolean): Partial<RoverState> {
  const batteryDrop = moving ? 0.25 : 0.02
  const noise = () => (Math.random() * 2 - 1) * 0.8
  return {
    battery: Math.max(0, Number((state.battery - batteryDrop).toFixed(2))),
    signalStrength: Math.min(100, Math.max(50, Number((state.signalStrength + noise()).toFixed(1)))),
    temperature: Number((state.temperature + (moving ? 0.12 : 0.02) + noise() * 0.2).toFixed(1)),
    commLatencyMs: Math.max(150, Math.floor(280 + Math.random() * 400)),
  }
}

export function parseCommand(raw: string): {
  type: 'MOVE_FORWARD' | 'MOVE_BACKWARD' | 'TURN_LEFT' | 'TURN_RIGHT' | 'STOP' | 'STATUS' | 'INVALID'
  value: number | null
  unit: 'METERS' | 'DEGREES' | null
} {
  const text = raw.trim().toUpperCase()
  const move = text.match(/^MOVE\s+(FORWARD|BACKWARD)\s+(-?\d+(\.\d+)?)$/)
  const turn = text.match(/^TURN\s+(LEFT|RIGHT)\s+(-?\d+(\.\d+)?)$/)

  if (move) {
    return {
      type: move[1] === 'FORWARD' ? 'MOVE_FORWARD' : 'MOVE_BACKWARD',
      value: Number(move[2]),
      unit: 'METERS',
    }
  }
  if (turn) {
    return {
      type: turn[1] === 'LEFT' ? 'TURN_LEFT' : 'TURN_RIGHT',
      value: Number(turn[2]),
      unit: 'DEGREES',
    }
  }
  if (text === 'STOP') return { type: 'STOP', value: null, unit: null }
  if (text === 'STATUS') return { type: 'STATUS', value: null, unit: null }
  return { type: 'INVALID', value: null, unit: null }
}

