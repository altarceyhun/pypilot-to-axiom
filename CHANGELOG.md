# Changelog

## [0.2.0](https://github.com/altarceyhun/pypilot-to-axiom/compare/v0.1.0...v0.2.0) (2026-12-06)


### Features

* recommend pypilot-to-st6002 in the App Store ([ac9381c](https://github.com/altarceyhun/pypilot-to-axiom/commit/ac9381c67b532958f5af2c96506b80c1dc5c51d2))

## 0.1.0 (2026-12-01)

First release.

* The pilot keys of a Raymarine Axiom control pypilot, directly over pypilot's TCP port: Standby, Steer to heading, ±1/±10, Steer to wind, Steer to nav (with a Go-To), Tack to port / starboard.
* A mode change while engaged only changes pypilot's mode; from standby the current heading becomes the target, checked against what the boat measures.
* A stopped Go-To: pypilot goes back to the Auto key mode, holding the current heading.
* Sends the steering status (127237, rudder limit from pypilot's rudder.range), heel and pitch (127257) and, when turned on, the rudder angle (127245).
* The plugin's own NMEA 2000 messages are kept out of Signal K.
* Settings in plain English, with a best-practice text for use next to pypilot-to-st6002.
