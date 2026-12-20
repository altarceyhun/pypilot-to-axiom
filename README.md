# pypilot-to-axiom

> [!WARNING]
> **Experimental.** This plugin can steer your boat. It has been tried on
> one boat only. Test every key at anchor first. Always have another way to
> stop the pilot.

Control [pypilot](https://pypilot.org) from a Raymarine Axiom plotter.

This is a Signal K plugin. The Axiom sees pypilot as a Raymarine autopilot.
You use the pilot controls on the Axiom, and pypilot steers the boat.

## What you need

- A Signal K server on Linux, connected to NMEA 2000 (`can0`)
- Node.js 22 or newer
- pypilot
- To follow a route: Signal K must send APB sentences to pypilot. You can
  use the signalk-to-nmea0183 plugin with APB turned on.

Turn off signalk-raymarine-pilot-bridge. It does the same job.

## Pilot keys

| On the Axiom | What pypilot does |
|---|---|
| Standby | Stops steering |
| Steer to heading (Auto) | Holds the current heading |
| Steer to wind | Holds the current wind angle |
| Steer to nav (Track) | Follows the route or Go-To |
| ±1 / ±10 | Changes the heading or wind angle. Does nothing in Standby or Track |
| Tack | Tacks the boat. pypilot chooses the side from the wind |

When you engage the pilot, the plugin checks the target. If it is more than
25° away from the boat's heading or wind angle, the pilot goes back to
Standby.

## Following a route

You can start a route or Go-To on the Axiom or in Signal K (for example in
Freeboard). Then press Track. If both have a route, pypilot follows the one
from Signal K.

**At each waypoint.** You choose what happens when the route moves to the
next waypoint:

- `confirm` (default): the Axiom shows an alarm. The boat holds its heading
  and turns after you accept.
- `auto`: the boat turns at once.
- `hold`: the boat holds its heading and leaves the route. Press Track to
  continue.

**Near a waypoint.** If the route has not moved on at 50 m from the
waypoint, pypilot holds its course. This stops the boat from turning back
when it passes the waypoint. If the next waypoint comes within 30 seconds
after passing, the route continues.

**At the end of the route.** The boat keeps going straight and the Axiom
shows "Pilot Route Complete". **The pilot is still steering**, so keep a
lookout.

**When you stop navigation.** The boat holds its current heading.

## Alarms on the Axiom

| Alarm | Meaning |
|---|---|
| Pilot Off Course | The boat is more than 20° off its target for 10 seconds. Not used in wind mode |
| Pilot Way Point Advance | The next waypoint is waiting for you |
| Pilot Route Complete | The route has ended |
| Pilot Drive Stopped | pypilot reports a motor problem |

## Data sent to the Axiom

- Heading
- Heel and pitch
- Rudder angle (off by default)

This data comes straight from pypilot. If pypilot stops sending a value,
the plugin stops sending it too.

Do not send the same data from another plugin. For example, turn off the
heading in signalk-to-nmea2000, and turn off signalk-rudder-n2k if you send
the rudder angle from here.

## Good to know

- The pilot set-up page on the Axiom opens only in Standby. You can change
  only the rudder limit there.
- The autopilot settings on the Axiom, such as "Automatically turn to next
  waypoint", do not change pypilot. Use the plugin settings.
- The Axiom shows wind mode only for a sailing boat. Set this with
  *Boat type*.
- The rudder bar on the Axiom has a fixed scale. The rudder limit setting
  does not change it.

## Settings

The default values are fine for most boats.

**pypilot**

| Setting | Default | Notes |
|---|---|---|
| pypilot address | `localhost` | The computer that runs pypilot |
| pypilot port | 23322 | |

**Pilot keys: what pypilot does**

| Setting | Default | Notes |
|---|---|---|
| Auto key: pypilot mode | `compass` | `gps` holds the course over ground. `keep` does not change between compass and gps |
| Wind key: pypilot mode | `apparent` | Or `true` wind. `keep` does not change between them |
| When a Go-To is stopped while pypilot follows it | `heading` | Holds the heading. `off` leaves it to pypilot |
| When the Go-To moves on to the next waypoint | `confirm` | Or `auto` or `hold`. See above |

**Pilot alarms on the Axiom**

| Setting | Default | Notes |
|---|---|---|
| Off-course alarm: degrees | 20 | 0 turns it off |
| Off-course alarm: after (seconds) | 10 | |
| Drive fault alarm | on | |

**NMEA 2000**

| Setting | Default | Notes |
|---|---|---|
| CAN interface | `can0` | |
| NMEA 2000 address | 204 | |
| Unique number | 1851204 | Do not change it later. The Axiom uses it to remember the pilot |
| Pilot name on the Axiom | `pypilot` | |
| Boat type | `sail` | |
| Tell SeaTalk1 instruments whether the pilot is engaged | on | |

**Extra data for the Axiom**

| Setting | Default | Notes |
|---|---|---|
| Send the heading | on | |
| Heading: send at most every (ms) | 100 | |
| Send heel and pitch | on | |
| Heel and pitch: send at most every (ms) | 200 | |
| Send the steering status | on | |
| Send the rudder angle | off | |
| Rudder number | 0 | |
| Rudder angle: send at most every (ms) | 200 | |
| Rudder angle the wrong way round | off | Turn on if the rudder shows on the wrong side |

## Use with an ST6002

[pypilot-to-st6002](https://github.com/altarceyhun/pypilot-to-st6002) does
the same job for a Raymarine ST6002 pilot head. You can use both plugins
together. Keep the default address and unique number in each one. Use the
same pypilot address and Wind key setting in both. Leave the Auto key on
`compass`, because Auto on the ST6002 always holds the compass heading.

## Credits

This plugin started from
[signalk-raymarine-pilot-bridge](https://github.com/Colug0/signalk-raymarine-pilot-bridge)
by Thomas Christoffel (MIT).

## License

MIT
