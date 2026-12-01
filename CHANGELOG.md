# Changelog

## [0.2.0](https://github.com/altarceyhun/pypilot-to-axiom/compare/v0.1.0...v0.2.0) (2026-12-01)


### Features

* new logo, p → R ([b34d444](https://github.com/altarceyhun/pypilot-to-axiom/commit/b34d444d2863e0edf5e47eed8a10a489ec2e7b44))

## 0.1.0 (2026-12-01)

First release.

* The pilot keys of a Raymarine Axiom control pypilot, directly over pypilot's TCP port: Standby, Steer to heading, ±1/±10, Steer to wind, Steer to nav (with a Go-To), Tack to port / starboard.
* A mode change while engaged only changes pypilot's mode; from standby the current heading becomes the target, checked against what the boat measures.
* A stopped Go-To: pypilot goes back to the Auto key mode, holding the current heading.
* Sends the steering status (127237, rudder limit from pypilot's rudder.range), heel and pitch (127257) and, when turned on, the rudder angle (127245).
* The plugin's own NMEA 2000 messages are kept out of Signal K.
* Settings in plain English, with a best-practice text for use next to pypilot-to-st6002.
