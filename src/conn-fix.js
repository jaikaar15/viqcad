// Corrections to the connection points the part converter works out from VEX's shapes. They are applied whenever a part
// is opened (library.js), so parts converted long ago get them too.
// Every number comes from measuring the part itself: z is along the shaft or peg, 0 where VEX put the part's origin.
const HALF = 3.175; // half a slot: a slot is one beam (6.35 mm) thick

const z = (t, v) => ({ t, p: [0, 0, v], a: [0, 0, 1] });
const y = (t, x, v, zz) => ({ t, p: [x, v, zz], a: [0, 1, 0] });

// A motor shaft has a thin disc near one end. That end goes into the motor up to the disc; the disc itself sits in the
// round hole of the beam against the motor. The converter saw the disc as a round pin and left the motor's end out.
const motorEnd = (end, beam) => (conn) => [...conn.filter((c) => c.t === 'S'), z('S', end), z('P', beam)];
// Snap shafts: square at both ends, round (or a disc) between them.
const snapShaft = (S, P) => () => [...S.map((v) => z('S', v)), ...P.map((v) => z('P', v))];
const plus = (...extra) => (conn) => [...conn, ...extra];
const without = (f) => (conn) => conn.filter((c) => !f(c));
// Balloon tires: what holds them is the narrow lip that sits in the hub's groove, not the wider space inside.
const bead = (r) => (conn) => conn.slice(0, 1).map((c) => ({ ...c, r }));

const FIX = {
  '228-2500-2234': motorEnd(0, -6.35), '228-2500-2236': motorEnd(0, -6.35), '228-2500-2238': motorEnd(0, -6.35),
  '228-2500-078': motorEnd(12.7, 6.35), '228-2500-094': motorEnd(19.05, 12.7), '228-2500-079': motorEnd(25.4, 19.05),
  '228-2500-091': snapShaft([-11.175, 3.175], [-3.175]), '228-2500-092': snapShaft([-16.6, 3.175], [-9.525, -3.175]), '228-2500-328': snapShaft([-12.7, 0], [-6.35]),
  // plugs the converter missed
  // Shaft Bushing: a shaft in one end, a pin on the other. Its hole is only half a pitch deep, so the last half slot of
  // a shaft goes in: that slot's middle is level with the bushing's face
  '228-2500-125': () => [z('A', -6.35), z('P', 3.175)],
  '228-2500-109': plus(z('P', 3.175)),                                              // 0.5x Pitch Standoff Extender
  '228-2500-1934': plus({ t: 'P', p: [21.105, 4.03, 7.9], a: [1, 0, 0] }, { t: 'P', p: [-61.445, 4.03, 7.9], a: [1, 0, 0] }), // Flexible Standoff
  '228-2500-1470': plus(y('P', 0, -12.7, 0)),                                       // Linear Motion Bracket (Snap)
  '228-2500-1473': plus(y('P', -31.75, -6.35, 0), y('P', 31.75, -6.35, 0)),         // Continuous Linear Motion Rack Gear
  '228-2500-240': plus(y('P', -4.86, -1.065, 18.9), y('P', 7.84, -1.065, 18.9)),    // intake flaps and the traction link, for tread links
  '228-2500-241': plus(y('P', -5.16, -3.505, 18.9), y('P', 7.54, -3.505, 18.9)),
  '228-2500-242': plus(y('P', 2.63, 8.855, 13.09), y('P', 15.33, 8.855, 13.09)),
  '228-2500-239': plus(y('P', 0.38, 2.265, 18.2), y('P', 13.08, 2.265, 18.2)),
  // points that aren't there: gaps between teeth and ribs that looked like holes, and pins found two or three times
  '228-2500-216': without((c) => c.t === 'A'),                                      // Rack Gear
  '228-2500-1700': without((c) => c.t === 'A'),                                     // Airplane Nose Hook
  '228-2500-219': without((c) => c.t === 'H'),                                      // Worm Gear
  '228-2500-324': (conn) => conn.filter((c, i) => conn.findIndex((q) => q.p.every((v, k) => Math.abs(v - c.p[k]) < 0.1)) === i), // Screw Segment
  '228-2500-093': () => [-3.175, 3.175, 15.875, 22.225].map((v) => z('P', v)),      // 2x3 Smooth Idler Pin
  '228-2500-1906': without((c) => c.p[2] < 0),                                      // Antenna: only its foot plugs in
  // wheels
  '228-2500-1951': bead(16.1), '228-2500-1952': bead(16.1), '228-2500-1957': bead(16.1),                                 // on the 32.2 mm hub
  '228-2500-1954': bead(24.25), '228-2500-1955': bead(24.25), '228-2500-1956': bead(24.25), '228-2500-1958': bead(24.25), // on the 48.5 mm hub
  '228-2500-164': plus({ t: 'W', p: [0, 0, 0], a: [0, 0, 1], r: 10, th: 5 }),       // the 20 mm pulley is the hub of the 100 mm travel tire
  '228-2500-207': plus({ t: 'T', p: [0, 0, 0], a: [0, 0, 1], r: 10, th: 5 }),
};

/** The part's connection points, put right. h: the header of a part file ({ id, name, conn }). */
export function fixConnectors(h) {
  // every Pitch Shaft longer than 12x once came out as a row of round pins, so gears and motors didn't grip it
  // (fixed in partconv.js since, but people have parts converted before that)
  if (/^\d+x Pitch Shaft$/.test(h.name) && h.conn.length && h.conn.every((c) => c.t === 'P')) {
    const { p, a } = h.conn[0], ts = h.conn.map((c) => (c.p[0] - p[0]) * a[0] + (c.p[1] - p[1]) * a[1] + (c.p[2] - p[2]) * a[2]), out = [];
    for (let t = Math.min(...ts) + HALF; t < Math.max(...ts) - 3; t += HALF) out.push({ t: 'S', p: p.map((x, k) => +(x + a[k] * t).toFixed(3)), a });
    return out;
  }
  const f = FIX[h.id]; return f ? f(h.conn) : h.conn;
}
