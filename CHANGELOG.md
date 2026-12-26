# Changelog

## [0.2.1](https://github.com/altarceyhun/pypilot-to-axiom/compare/v0.2.0...v0.2.1) (2026-12-26)


### Bug Fixes

* keep a mode chosen in Signal K or pypilot when leaving the route ([477c48f](https://github.com/altarceyhun/pypilot-to-axiom/commit/477c48f14fb9d020e59ecd07b9ae2547e1efc088))

## [0.2.0](https://github.com/altarceyhun/pypilot-to-axiom/compare/v0.1.0...v0.2.0) (2026-12-20)


### ⚠ BREAKING CHANGES

* the setting "Rudder angle only from" is gone, the rudder angle always comes from pypilot

### Features

* hold the course near a waypoint and say when the route is complete ([93d78f0](https://github.com/altarceyhun/pypilot-to-axiom/commit/93d78f01198b45253f8d1a0a06e3c067e51559f5))
* pilot set-up page, autopilot alarms and waypoint advance ([692cdc6](https://github.com/altarceyhun/pypilot-to-axiom/commit/692cdc6093ef3a507d99f888c4b8db7f930e622c))
* read heading, heel, pitch and rudder angle straight from pypilot ([93d78f0](https://github.com/altarceyhun/pypilot-to-axiom/commit/93d78f01198b45253f8d1a0a06e3c067e51559f5))
* recommend pypilot-to-st6002 in the App Store ([ac9381c](https://github.com/altarceyhun/pypilot-to-axiom/commit/ac9381c67b532958f5af2c96506b80c1dc5c51d2))
* send the heading as PGN 127250, as an EV-1 does ([a95b0c8](https://github.com/altarceyhun/pypilot-to-axiom/commit/a95b0c83012c0c2dcdcafa49dec1be93c19e98cc))


### Bug Fixes

* answer the Axiom's MDS queries so manual source selection works ([c605458](https://github.com/altarceyhun/pypilot-to-axiom/commit/c605458e51f6204abcef30e5683d53fbe352d291))
* clear the destination at once when navigation stops on the Axiom ([93d78f0](https://github.com/altarceyhun/pypilot-to-axiom/commit/93d78f01198b45253f8d1a0a06e3c067e51559f5))
* let the Axiom start Track while pypilot is in gps mode ([93d78f0](https://github.com/altarceyhun/pypilot-to-axiom/commit/93d78f01198b45253f8d1a0a06e3c067e51559f5))
* take part in the Axiom's manual source selection ([ea2be88](https://github.com/altarceyhun/pypilot-to-axiom/commit/ea2be88eb8c16e9f74c34d75a96abdbe68c87ce7))


### Documentation

* a shorter README in simple English ([93d78f0](https://github.com/altarceyhun/pypilot-to-axiom/commit/93d78f01198b45253f8d1a0a06e3c067e51559f5))

## 0.1.0 (2026-12-01)

First release.

* The pilot keys of a Raymarine Axiom control pypilot, directly over pypilot's TCP port: Standby, Steer to heading, ±1/±10, Steer to wind, Steer to nav (with a Go-To), Tack to port / starboard.
* A mode change while engaged only changes pypilot's mode; from standby the current heading becomes the target, checked against what the boat measures.
* A stopped Go-To: pypilot goes back to the Auto key mode, holding the current heading.
* Sends the steering status (127237, rudder limit from pypilot's rudder.range), heel and pitch (127257) and, when turned on, the rudder angle (127245).
* The plugin's own NMEA 2000 messages are kept out of Signal K.
* Settings in plain English, with a best-practice text for use next to pypilot-to-st6002.
