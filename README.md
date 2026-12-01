# pypilot-to-axiom

> [!WARNING]
> **Experimental.** This plugin lets a Raymarine Axiom plotter engage and
> steer your pilot. Try every key at anchor first, keep another way to stop
> the pilot within reach, and expect changes between versions. Not tried
> under way yet.

A Signal K plugin that lets you control [pypilot](https://pypilot.org) from
the pilot controls of a Raymarine Axiom plotter. The Axiom shows pypilot's
mode, heading and target, and can also show the rudder angle, heel and
pitch.

## How it works

The plugin joins the NMEA 2000 network as a Raymarine autopilot course
computer (address 204), so the Axiom finds a pilot and opens its pilot
controls. When you press a pilot key on the Axiom, the plugin turns it into
a pypilot command. pypilot's answer goes back to the Axiom once a second.

The plugin talks to pypilot directly, over pypilot's own TCP port (23322).
No other autopilot plugin is needed in between.

| Axiom | pypilot |
|---|---|
| Standby | disengaged (`ap.enabled=false`) |
| Steer to heading | engaged in the *Auto key* mode (compass by default), holding the heading the boat has now |
| Steer to wind | engaged in the *Wind key* mode (wind or true wind), holding the wind angle the boat has now |
| Steer to nav | engaged in nav mode, following the Go-To |
| ±1 / ±10 | the target changes by that much; in wind mode the wind angle changes |
| Tack to port / starboard | pypilot tacks. It waits `ap.tack.delay` first and picks the side by the wind itself |

How the plugin changes pypilot's mode:

1. **The pilot is already engaged** (for example you go from Steer to
   heading to Steer to wind): the plugin only tells pypilot the new mode.
   pypilot keeps the boat where it is and sets the new target itself. The
   boat does not turn suddenly, and the pilot does not go to standby in
   between.
2. **The pilot is in standby:** the plugin first sets the mode, then tells
   pypilot to take the boat's heading (or wind angle) right now as the
   target, and then engages. Without this, pypilot could pick up an old
   target and turn the boat towards it.
3. **Safety check:** after engaging, the plugin compares pypilot's target
   with the heading (or wind angle) the boat measures. If they are more
   than 25° apart, something went wrong, and the plugin puts pypilot back
   in standby at once.

±1 / ±10 are never sent while pypilot is in standby (pypilot would take
them as a manual rudder move) or in nav mode (pypilot steers the course
itself there).

### Go-To

A Go-To on the Axiom reaches Signal K, and Signal K's NMEA 0183 output
passes it to pypilot as APB sentences. Once pypilot has them, it offers its
nav mode and Steer to nav works. Restart XTE and Advance waypoint on the
Axiom only change the destination; pypilot follows them within a couple of
seconds.

When you stop the Go-To while pypilot follows it, pypilot would keep the
last bearing. So the plugin watches for this: after two seconds without a
destination, it puts pypilot back in the *Auto key* mode, holding the
heading the boat has now.

### What else the plugin sends

From its address (204):

- **Steering status** (PGN 127237), once a second: the pilot mode, the
  heading to steer, the heading, and how far the rudder can go (pypilot's
  `rudder.range`).
- **Heel and pitch** (PGN 127257) from `navigation.attitude` (pypilot's
  IMU).
- **Rudder angle** (PGN 127245) from `steering.rudderAngle`, when turned
  on. Turn off signalk-rudder-n2k if you use this, or there will be two
  rudders on the network.

### Its own messages stay out of Signal K

The Signal K server reads NMEA 2000 like any other device, so it would take
the plugin's own messages back in (pilot state, target, boat type from
`can0.204`). The plugin drops everything that comes from its own address
before it reaches Signal K.

## What works

| | |
|---|---|
| Standby, Steer to heading | yes |
| ±1 / ±10 in Steer to heading | yes; the Axiom shows the new target at once |
| Steer to wind, ±1 / ±10 | yes; pypilot holds the wind angle the Axiom shows, through 0° and 180° too |
| Steer to nav with a Go-To | yes; Restart XTE and Advance waypoint follow, Stop Go-To holds the current heading |
| Tack to port / starboard | yes, in wind mode; pypilot chooses the side by the wind |
| Rudder angle, heel and pitch on the Axiom | yes. The Axiom's rudder bar has a fixed scale: at full rudder it stops about halfway |
| No Drift, pilot alarms, the Axiom's pilot set-up page | not done. The set-up page keeps loading, because the Axiom waits for answers to pilot settings the plugin does not know |
| Routes | the Axiom puts no whole route on NMEA 2000, only the active leg, so routes are not synced |

## Requirements

- A Signal K server on Linux, with the NMEA 2000 network on SocketCAN
  (`can0`). The plugin opens its own CAN channel through the server's
  canboatjs and claims its own address.
- Node.js 22 or newer.
- pypilot, reachable over the network on its TCP port (23322 by default).
- For Steer to nav: Signal K must send APB over NMEA 0183 (for example
  signalk-to-nmea0183 with APB, on port 10110), and pypilot must read it
  (pypilot's NMEA client set to that address and port).
- Turn off signalk-raymarine-pilot-bridge (it would claim the same address)
  and, if you send the rudder angle from here, signalk-rudder-n2k.

## Settings

A short best-practice text is shown above the settings in the Admin UI.

**pypilot**

| Setting | Default | |
|---|---|---|
| pypilot address | `localhost` | IP or name of the computer pypilot runs on |
| pypilot port | 23322 | change only if you changed it in pypilot |

**Pilot keys: what pypilot does**

| Setting | Default | |
|---|---|---|
| Auto key: pypilot mode | compass | `compass`, `gps` (course over ground) or `keep` (stay in whichever pypilot is in) |
| Wind key: pypilot mode | apparent | `apparent` (pypilot wind), `true` (pypilot true wind) or `keep` |
| When a Go-To is stopped | heading | `heading`: hold the current heading; `off`: leave it to pypilot |

**NMEA 2000**

| Setting | Default | |
|---|---|---|
| CAN interface | `can0` | |
| NMEA 2000 address | 204 | |
| Unique number | 1851204 | the Axiom remembers its pilot by it: do not change it once set |
| Pilot name on the Axiom | empty: `pypilot` | |
| Boat type | sail | the Axiom offers Steer to wind only for a sailing boat |
| Tell SeaTalk1 instruments whether the pilot is engaged | on | |

**Extra data for the Axiom**

| Setting | Default | |
|---|---|---|
| Send heel and pitch | on | |
| Heel and pitch: send at most every (ms) | 200 | |
| Send the steering status | on | |

**Rudder angle**

| Setting | Default | |
|---|---|---|
| Send the rudder angle | off | |
| Rudder number | 0 | |
| Rudder angle: send at most every (ms) | 200 | |
| Rudder angle the wrong way round | off | for a sensor that reports + to port |
| Rudder angle only from | empty | a Signal K source; empty: any source that is not NMEA 2000 |

Settings saved by an older version are read and saved again in these
groups; settings that are gone are dropped.

## Other plugins

- **[pypilot-to-st6002](https://github.com/altarceyhun/pypilot-to-st6002)**
  does the same for a Raymarine SeaTalk1 pilot head (ST6002, ST7002, …)
  behind a SeaTalk-STNG converter. Both plugins can run at the same time.
  To use them together:
  1. Give each its own NMEA 2000 address and unique number. Keep the
     defaults: 204 / 1851204 here, 205 / 1851205 there.
  2. Enter the same pypilot address and port in both.
  3. Choose the same *Auto key* and *Wind key* modes in both.
  4. Only this plugin sends the rudder angle and handles a stopped Go-To.
- **[signalk-raymarine-pilot-bridge](https://github.com/Colug0/signalk-raymarine-pilot-bridge)**
  by Thomas Christoffel (MIT) is where this plugin started; this repository
  keeps its history. Do not run both.

## License

MIT
