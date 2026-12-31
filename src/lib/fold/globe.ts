// The camera looks along -Z at a unit sphere. Scale its tangent circle
// to the icon rim. A point faces the camera exactly when D * Z >= 1.
const distance = 4
const focal = 6.5 * Math.sqrt(distance ** 2 - 1)
const step = Math.PI / 3
const rad = Math.PI / 180
type Point = [number, number]

export function project(latitude: number, longitude: number): Point {
  const ring = Math.cos(latitude)
  const k = focal / (distance - ring * Math.cos(longitude))
  return [8 + k * ring * Math.sin(longitude), 8 - k * Math.sin(latitude)]
}

function xy([x, y]: Point) {
  return Number(x.toFixed(3)) + ' ' + Number(y.toFixed(3))
}

// Fit four cubic segments through the projected arc. The command count
// stays constant, including when the arc has just passed behind the globe.
function arc(half: number, point: (angle: number) => Point) {
  const points = Array.from({ length: 13 }, (_, i) => point((half * (i - 6)) / 6))
  let d = 'M' + xy(points[0])
  for (let i = 0; i < 12; i += 3) {
    const [a, b, c, end] = points.slice(i, i + 4)
    const control = (j: number) => (18 * b[j] - 9 * c[j] - 5 * a[j] + 2 * end[j]) / 6
    const other = (j: number) => (18 * c[j] - 9 * b[j] - 5 * end[j] + 2 * a[j]) / 6
    d += 'C' + xy([control(0), control(1)]) + ' ' + xy([other(0), other(1)]) + ' ' + xy(end)
  }
  return d
}

function horizon(angle: number) {
  return Math.acos(Math.min(1, 1 / (distance * Math.cos(angle))))
}

const limb = horizon(0)
export const parallels = [17 * rad, -17 * rad]
  .map((lat) => arc(horizon(lat), (lng) => project(lat, lng)))
  .join('')

export function meridians(phase: number) {
  // Two meridians enter from behind the rim while two leave on the right.
  return [-2.5, -1.5, -0.5, 0.5]
    .map((index) => {
      const lng = Math.min(limb, Math.max(-limb, (index + phase) * step))
      return arc(horizon(lng), (lat) => project(-lat, lng))
    })
    .join('')
}

export const restingGlobe = meridians(0)
let track: string | undefined
export function rotation() {
  // Only active search icons need the interpolated paths. Share them across
  // sessions and let the browser handle the in-between frames.
  return (track ??= Array.from({ length: 17 }, (_, i) => {
    const t = i / 16
    // Advance two intervals on a single speed curve, without slowing midway.
    const phase = t - (0.72 * Math.sin(2 * Math.PI * t)) / (2 * Math.PI)
    return '--longitude-' + i + ':path("' + meridians(2 * phase) + '")'
  }).join(';'))
}
