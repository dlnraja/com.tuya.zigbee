# Credits & Acknowledgments

## Core Framework
- **Athom BV** - Homey SDK3, node-homey-zigbeedriver, node-zigbee-clusters
- **Homey Developer Documentation** - apps.developer.homey.app

## SVG Icons & Image Assets
- **athombv/homey-vectors-public** - Official Homey SVG vector icons for device capabilities and UI elements
- **Joolee/Homey-SVG-Icons** - Community-maintained SVG capability icons for Homey devices

## Tuya Protocol References
- **JohanBendz/com.tuya.zigbee** - Original Tuya Zigbee app for Homey (TuyaSpecificClusterDevice, DP constants, sub-devices)
- **Koenkk/zigbee-herdsman-converters** - Z2M device definitions and Tuya converters
- **zigpy/zha-device-handlers** - ZHA Tuya quirks (zhaquirks/tuya/)
- **jasonacox/tinytuya** - Tuya local protocol implementation
- **make-all/tuya-local** - Tuya Local for Home Assistant (YAML config DP mappings)
- **rospogrigio/localtuya and forks (e.g. xZetsubou/hass-localtuya)** (GPL-3.0) - localtuya and forks: inspiration only, no code copied. Behaviour notes in our own words: `docs/automation/localtuya-study.md`.
- **dresden-elektronik/deconz-rest-plugin** - deCONZ Tuya support and Data Point Protocol documentation

## Community Contributors
- **Bastien house diagnostics, 2026-11-06/07 (redacted, P3265)** — ideas only, no log text copied. The same sleepy-button `sendFrame` fallback and the label/size JSON note are reliability-compatible on this line. `JSON.parse` stays native. The crash file is not named, and this is not a release.
- **AreAArseth/com.hobeian** - Hobeian Zigbee devices
- **drenso/com.tuya2** - TypeScript Tuya cloud app (OAuth2 patterns)
- **gpmachado** (`gpmachado/com.gpm.homesuite`, GPL-3.0, ideas only — no code copied) — availability last-seen / rejoin ideas, lifecycle `onUninit` teardown, Poll Control skip on sleepy nodes, Homey settings over ZCL dump, interview-driven sacred couples
- **andiwirz** - Protocol auto-detect, DP discovery tool
- **iBush** (Switcher app for Homey, [community t/160624](https://community.homey.app/t/160624)) - ideas only, our own code: timer-for-a-set-time card, time-left token / timer-running trigger, auto-shutdown, child-lock, correct-known-AC-state.
- **rebtor** - TuyAPI local control
- **jurgenheine** - Cloud API patterns
- **robertklep/homey-tuya-zigbee** - Community Tuya Zigbee
- **codetheweb/tuyapi** - Node.js Tuya API
- **blakadder/zigbee** - Zigbee device database
- **gpmachado/com.gpm.homesuite** - GPL-3.0 study only (no code copied): onUninit teardown, Poll Control skip

## Homey Community Forum Contributors
- **dlnraja** - App author, primary maintainer, TITAN Protocol architect
- **Peter** - Issue #2090 (HOBEIAN water leak sensor), active device reporter
- **JohanBendz** - Original Tuya Zigbee app author (com.tuya.zigbee), foundational patterns
- **Community members** - All forum contributors who reported issues #2091, #5472, #388, #383, #420, #417 and requested device support
- **Reddit communities** - r/homey, r/zigbee, r/homeautomation for cross-platform device knowledge

## Forum-Based Device Reporters
- **motren** — device interview of the TS0044 scene remote `_TZ3000_pd9mpyh4` (JohanBendz/com.tuya.zigbee#1534); placed on `scene_switch_4` 2026-10-25
- **Peter** - HOBEIAN ZG-222Z water leak sensor (Issue #2090)
- **Community** - MMWave radar motion sensor (Issue #420)
- **Community** - Bed sensor verification (Issue #383)
- **Community** - Rain sensor _TZ3210_tgvtvdoc (Issue #388)
- **Community** - Multiple fingerprint additions (Issue #417)

## Multi-Manufacturer Device Support
- **Tuya ecosystem** - One manufacturer produces thousands of device variants
- **Z2M/ZHA communities** - Cross-reference database for DP mappings
- **Homey Community Forum** - Real-world device reports and testing

## Repositories Studied
- **JohanBendz/com.tuya.zigbee** - TuyaSpecificClusterDevice, DP constants, sub-devices
- **Koenkk/zigbee-herdsman-converters** - Z2M Tuya converters, modernExtend patterns
- **zigpy/zha-device-handlers** - ZHA Tuya quirks (zhaquirks/tuya/)
- **jasonacox/tinytuya** - Tuya local protocol implementation
- **make-all/tuya-local** - Tuya Local for Home Assistant (YAML config DP mappings)
- **dresden-elektronik/deconz-rest-plugin** - deCONZ Tuya Data Point Protocol
- **athombv/node-homey-zigbeedriver** - Official Zigbee driver framework
- **athombv/node-zigbee-clusters** - ZCL cluster implementations
- **athombv/com.ikea.tradfri** - Reference Homey Zigbee app
- **athombv/homey-apps-sdk-issues** - SDK issue tracker and workarounds
- **athombv/homey-vectors-public** - Official SVG vector icons
- **Joolee/Homey-SVG-Icons** - Community SVG capability icons
- **codetheweb/tuyapi** - Node.js Tuya local API
- **blakadder/zigbee** - Cross-platform Zigbee device database
- **gpmachado/com.gpm.homesuite** - GPL-3.0 study only (no code copied)

## Device Database
- **zigbee.blakadder.com** - Cross-platform device fingerprints
- **Zigbee2MQTT Supported Devices** - 5473+ devices from 577+ vendors
- **CSA IoT** - Zigbee certified products (csa-iot.org)
- **Zigbee2MQTT** - 5473+ device definitions from 577+ vendors

## Advanced Feature Inspirations
- **Bayesian presence scoring** - Academic research on multi-sensor fusion for occupancy detection
- **Battery health monitoring** - NASA Battery Health Management research (capacity fade, RUL estimation)
- **Zigbee mesh topology** - Zigbee Alliance mesh networking specifications
- **Energy monitoring** - Smart meter standards (DLMS/COSEM) for consumption tracking
- **Signal triangulation** - Indoor positioning research using RSSI-based localization

## Documentation Sources
- **Homey SDK3 Documentation** - apps.developer.homey.app
- **Zigbee Cluster Library (ZCL)** - Zigbee Alliance specifications
- **Tuya Developer Platform** - developer.tuya.com
- **Node.js Best Practices** - Node.js official documentation and community patterns

## Smart Features Ecosystem (v9.0.4xx, P92.10x)
- **zigbee2mqtt availability feature** — device online/offline monitoring with per-power-source timeouts, adapted as passive `DeviceAvailabilityManager` (flow triggers `device_became_unavailable` / `device_back_online`, condition, report action)
- **ZHA availability timeouts** — mains/battery timeout model (2 h / 6 h), cross-checked against our 15 min / 24 h choice
- **Philips Hue / Hue Zigbee app (JohanBendz sdk3)** — adaptive lighting, natural light emulation, wakeup ramps (`AdaptiveLightingManager`, `TransitionEngine`) ; flow actions **Alert**/**Blink** (notre `light_alert_blink` via ZCL Identify + fallback impulsions avec restauration d'état) et **suppress_sensor** (notre `SensorSuppressionManager` centralisé, avec filtrage motion-only et auto-expiration)
- **SmartThings Edge drivers** — device health/watchdog patterns for predictive alerts (`PredictiveHealthEngine`)
- **Tuya Smart Life app** — inching/pulse relay mode (`device_pulse` avec restauration d'état), random timing anti-cambriolage (notre `PresenceSimulationManager`), countdown timers (notre `device_countdown_off` avec fallback minuteur logiciel), **cycle timing** (notre `device_cycle` ON/OFF ×N avec restauration), power-on behavior
- **Hubitat Mode Manager / SmartThings location modes** — home modes day/evening/night/away (`HomeModeManager`), en version pilotée par l'élévation solaire réelle avec priorité au choix manuel
- **ZCL standard (Zigbee Cluster Library)** — Identify cluster (`light_alert_blink`), LevelControl `moveToLevelWithOnOff` (`light_smooth_dim`) — chaîne de fallback systématique natif → Tuya DP → émulation logicielle (`FeatureFallbackRouter`) couvrant les 431 drivers
- **TinyTuya (jasonacox)** — protocoles 3.1-3.5 (AES-GCM v3.5), scanner UDP ports 6666/6667/6668/7000, modèle de retry de connexion — base de notre WiFi local-first et du pairing automatique 1 clic
- **codetheweb/tuyapi** — client TCP Tuya (sessions, heartbeat, commandes DP)
- **Hubitat Rule Machine** — generic condition/trigger composition inspiration (`ConditionEngine`, `condition_all_met`)
- **openHAB Zigbee binding (EPL-2.0)** — attribute reporting intervals research
- **Jeedom / Home Assistant** — availability and energy dashboard UX patterns

## Community Forks & Contributors (audited 2026-08)
- **packetninja/com.tuya.zigbee** — backlight control methods v5.5.929 (DP15/DP16/DP101-104, countdown DP7-9), Bseed switches — integrated
- **Diddern / onesilop / map1981** — 2026-08 JohanBendz PRs #1439 Wing TS0203, #1437 `_TZ3000_k6fvknrr` dual outlet, #1435 HOBEIAN ZG-305Z; Dooya DP1 command path reimplemented in UnifiedCoverBase (P217)
- **ErnieV/com.tuya.zigbee** — Quoya M515EGBZTN curtain support (position inversion, DP16 upper/lower limits) + Zbeacon TS011F plug energy routing — integrated
- **map1981/com.tuya.zigbee** — Dooya curtain driver exploration
- **onesilop, MalmFredrik, arjanlemmers, MartijnEisses, macmonty, pixelwiese, Robsta86, pkuijpers, bmalkow** — forks audited for device additions
- **gpmachado/com.gpm.homesuite** (GPL-3.0, studied — original reimplementation only) — Zemismart/NovaDigital/Sonoff field behaviour: availability last-seen, rejoin, onUninit teardown, Poll Control skip, settings-over-dump
- **Jocke_Wallen** — Moes TS0044 `_TZ3000_kfu8zapd` remote (forum #2098-2104)
- **blutch32** — HOBEIAN ZG-303Z soil sensor pairing variants (forum #2101)
- **Nigel_Scott** — HOBEIAN ZG-204ZP/ZK presence `_TZE200_ka8l86iu` (forum #2112, issue #382)
- **Joep_Vullings** — Insoma 2-way irrigation valve `_TZE284_fhvpaltk` (forum #2102/#2105, issue #260)
- **FrankP** — TS0042 2-button remote `_TZ3000_tzvbimpq` routing (forum #1689/#1745)
- **thierry_arguimbau** — `_TZE204_dhotiauw` dual energy meter (forum #2115)
- **Tobias-B, Lucas360, Rikjes, tlink, Or36, vikino, Cam, Haadeess, Lachee, Mikko_Vayrynen, Ronald_Bok, xfiler, DominikPL, robertklep** — diagnostic reports that drove crash fixes

## Tooling & Free Data Channels (integrated 2026-08)
- **Panniantong/agent-reach** (MIT) — free agent channel layer; its web channel routes to Jina Reader, RSS channel powers our forum RSS cross-check workflow (`agent-reach.yml`)
- **Jina AI Reader** (r.jina.ai) — keyless free web reader, tier-1 fallback of `lib/scraper/reader-fallback.js`
- **firecrawl/firecrawl-mcp-server** (MIT) — scrape/search; used as budget-capped tier-2 fallback (FIRECRAWL_DAILY_MAX, free tier protected) and keyless MCP endpoint
- **Exa** (via mcporter MCP) — free keyless semantic search channel
- **yt-dlp** — media metadata channel (Agent Reach backend)
- **homey-api / Athom Apps API** — build/crash statistics, delegation token flow (mapped in `docs/HOMEY_DEV_PORTAL_MAP.md`)
- **Kimi Code CLI + WebBridge** — autonomous CI repair, portal cartography, forum operations

## Tuya Wi-Fi Local-First (Smart Life / white-label, 2026-10)
Sources actually used or consulted for the Wi-Fi local stack (`lib/tuya-local/`):
- **[tuya/tuya-device-sharing-sdk](https://github.com/tuya/tuya-device-sharing-sdk)** (MIT, © 2023 Tuya) — *ported* to JavaScript in `TuyaSharingClient.js`: Smart Life "User Code + QR" login, request signing and AES-GCM envelope. Lets users fetch local keys without a Tuya IoT developer account.
- **[make-all/tuya-local](https://github.com/make-all/tuya-local)** (MIT, Jason Rumney and contributors) — consulted: QR flow (`cloud.py`, `config_flow.py`), public client id / `haauthorize` schema, QR payload format, device fields.
- **[Home Assistant core – Tuya integration](https://github.com/home-assistant/core/tree/dev/homeassistant/components/tuya)** (Apache-2.0) — consulted: sharing client id / schema constants (facts only).
- **[codetheweb/tuyapi](https://github.com/codetheweb/tuyapi)** (MIT) — runtime dependency: LAN protocol 3.1–3.5 including 3.4/3.5 session-key negotiation.
- **[jasonacox/tinytuya](https://github.com/jasonacox/tinytuya)** (MIT) — consulted: 6699 frame layout and optional return code (`message_helper.py`), UDP discovery keys, scanner/wizard behaviour.
- **[tuya/tuya-connector-nodejs](https://github.com/tuya/tuya-connector-nodejs)** — consulted for the OpenAPI signature string format (empty optional-headers line, sorted query). No code copied.
- **[andiwirz/com.tuyalocal](https://github.com/andiwirz/com.tuyalocal)** (MIT) — Homey Tuya-local app: frequency-first protocol order, command gap, stale-data watchdog patterns (reimplemented earlier, credited in code).
- **[Drenso/com.tuya2](https://github.com/Drenso/com.tuya2)**, **[jurgenheine/com.tuya.cloud](https://github.com/jurgenheine/com.tuya.cloud)** (MIT), **[rebtor/nl.rebtor.tuya](https://github.com/rebtor/nl.rebtor.tuya)** (MIT) — earlier Homey Tuya apps whose cloud/LAN patterns informed the original design.

## IR blasters — Zigbee Zosung + Tuya Wi-Fi (P3063, 2026-10-26)
Own implementation in `lib/ir/ZosungIRProtocol.js`, `lib/ir/TuyaWifiIRProtocol.js` and `lib/ir/IRFormatConverter.js`; no upstream code copied:
- **[Koenkk/zigbee-herdsman-converters](https://github.com/Koenkk/zigbee-herdsman-converters)** (MIT, Koen Kanters and the `zosung.ts` contributors) — consulted: 0xED00 frame layout (msgpart + msgpartcrc), chunk sizes, Code00 resend, ZG-IR01 seq 0, `{key_num,key1}` message.
- **[mildsunrise — Tuya IR code format notes](https://gist.github.com/mildsunrise/1d576669b63a260d2cff35fda63ec0b5)** — consulted: FastLZ-style block layout of Tuya `key_code`.
- **[jbouwh — Home Assistant Tuya IR encoder gist](https://gist.github.com/jbouwh)** — consulted: literal-only encoding is the safe choice for cheap Tuya IR chips.
- **[jasonacox/tinytuya](https://github.com/jasonacox/tinytuya)** (MIT) — consulted: `IRRemoteControlDevice` control types 1/2, `send_ir` / `study` / `study_exit` / `study_key`, learned code on DP202 or DP2.
- **[make-all/tuya-local](https://github.com/make-all/tuya-local)** (MIT, Jason Rumney and contributors) — consulted: single-DP `send_ir` JSON with `"1"` raw prefix, multi-DP send, split of long gaps.

## Reports and automation (P3069, 2026-10-26) — ideas only, written in our own words
- **GitHub** — the job summary feature (`$GITHUB_STEP_SUMMARY`) and its docs gave us the "one short page per run" format.
- **The Renovate and Dependabot maintainers** — their PR bodies taught us to fold long detail into collapsed blocks and keep the top short.
- **rhysd (actionlint)** — static checks for every workflow; our hygiene and report ratchets follow the same "fail only on new debt" spirit.
- **The Homey Community forum moderators and the Zigbee2MQTT / ZHA trackers** — their habit of linking to a post instead of pasting it is
  the rule our reports now follow: ID, link, author, then a summary in our words (`scripts/lib/report-writer.js`).
- **GitHub Actions docs (concurrency groups)** — the one-running, one-waiting rule behind our Node 22 setting: pushes let the running job finish, PRs still cancel (`docs/knowledge/CI_CONCURRENCY.md`); now also on the seven push-triggered checks listed there.
- **Athom Homey SDK docs, "Zigbee firmware updates" page** (Athom docs team, https://apps.developer.homey.app/wireless/zigbee/zigbee-firmware-updates) — the line about firmware files being stored apart from the app and fetched only when an update starts is told in our own words in `docs/knowledge/OTA_AUDIT_P2932.md` (master branch), not pasted.
- **Community commenters on our issues** (john1v, pemikalsen-sudo, Ssssneak, late4marshmellow, dalobalo and others) — `reports/COMMUNITY-INTELLIGENCE.md` no longer reproduces their comments; each entry keeps the author, the issue link and a one-line topic, so the original stays where they wrote it. Thank you for the reports.
- No code was copied from these projects; the helper and the ratchet (`scripts/ci/report-structure-ratchet.js`) are our own.

## Licenses (SPDX)

| Project | License | Usage |
|---------|---------|-------|
| JohanBendz/com.tuya.zigbee (upstream) | **MIT** | Origine du fork — attribution dans NOTICE |
| Koenkk/zigbee-herdsman-converters (Z2M) | **MIT** | Données factuelles DPs/empreintes |
| zigpy/zha-device-handlers (ZHA) | **Apache-2.0** | Quirks Tuya, IDs corrompus documentés |
| dresden-elektronik/deconz-rest-plugin | **BSD-3-Clause** | DDF, Tuya Data Point Protocol |
| jasonacox/tinytuya | **MIT** | Protocole local Tuya (WiFi) |
| codetheweb/tuyapi | **MIT** | API locale Tuya |
| make-all/tuya-local | **MIT** | Mappings DP (YAML) |
| tuya/tuya-device-sharing-sdk | **MIT** | Porté en JS (`TuyaSharingClient.js`) — login QR Smart Life |
| home-assistant/core (Tuya) | **Apache-2.0** | Constantes client id / schéma (faits) |
| andiwirz/com.tuyalocal | **MIT** | Patterns Homey Tuya local (réimplémentés) |
| jurgenheine/com.tuya.cloud | **MIT** | Patterns cloud Homey |
| rebtor/nl.rebtor.tuya | **MIT** | Patterns tuyapi Homey |
| blakadder/zigbee | **MIT** | Base de données d'empreintes |
| athombv (SDK3, zigbeedriver, zigbee-clusters) | **MIT** | Framework |
| OpenHAB Zigbee binding | **EPL-2.0** | Recherche intervalles de reporting |
| SmartThings Edge drivers | **Apache-2.0** | Patterns Tuya DP |
| gpmachado/com.gpm.homesuite | **GPL-3.0** | Study only — no code copied; behaviour reimplemented under MIT |

> Voir **NOTICE** à la racine pour les attributions complètes. Les empreintes,
> numéros de datapoint et comportements protocolaires sont des données
> factuelles d'interopérabilité (non copyrightables) ; tout le code original
> de ce dépôt est sous **MIT** (voir LICENSE).

## Device coordinator (spec 003, simple stable version) — ideas only
- JohanBendz Tuya Zigbee apps, Koenkk/zigbee-herdsman-converters, zigpy/zha-device-handlers, deCONZ, localtuya (study only): cross-channel button press de-duplication ideas. `lib/coordinator/SimpleButtonGate.js` is original MIT code.

## Inspiration
- All community members who reported issues and requested devices
- The Homey community forum contributors
- Reddit r/homey, r/zigbee, r/homeautomation communities
- GitHub issue reporters who help improve device compatibility
- The open-source Zigbee community for protocol documentation and device databases
- **Johan Bendz** and the reporters of JohanBendz/com.tuya.zigbee #1298, #414, #1486, #1315 (PR #1508) — interviews of HOBEIAN ZG-102ZL / `_TZE200_pay2byax` contact+lux sensors; Koenkk/zigbee-herdsman-converters `hobeian.ts` for the DP layout. Our rules: `docs/rules/JOHAN_1298_CONTACT_LUX.md`.
- **Johan Bendz** and the reporters of JohanBendz/com.tuya.zigbee #1113, #1475, #1008, #925 — physical interviews showing one eWeLink/SNZB-03 identity used by a PIR and a water detector, and the "disambiguate by IAS zoneType" approach. Our rules: `docs/rules/JOHAN_1113_AMBIGUOUS_IAS_IDENTITY.md`.
- X scan 2026-10-04 (our own summaries in `docs/knowledge/FIELD_NOTES_2026-10_X_SCAN.md`, no code copied): Somfy developer docs (Somfy-Developer/Somfy-TaHoma-Developer-Mode), Mick Vleeshouwer / iMicknl (pyoverkiz, MIT) and the Home Assistant Overkiz integration (Apache-2.0) — "My" position and cover behaviour ideas; LiXee / Akila, faire-ca-soi-meme.fr (ZLinky_TIC, LiXee-Box v2.22 notes); devbis (z03mmc); Gonzague Dambricourt; Jasmine Mannan (XDA); J. Stabentheiner; Home Assistant blog (ubisys); zhaoxuya520 (reverse-skill routing pattern → `skills/ROUTING.md`); home-assistant-libs/tuya-device-handlers (MIT, source registry); the "everything-claude-code" (ECC) Claude Code setup as described by @S0N_IA (agent-config scan idea -> P2800 gate, own implementation).
- Covers P2801/P2802 (2026-10-04, own implementation, no code copied): paced execution queue, closure+orientation step and Identify ideas from Mick Vleeshouwer / iMicknl (pyoverkiz, MIT) and the Home Assistant Overkiz integration (Apache-2.0); ZCL Identify 0x0003 / Window Covering 0x0102 (Connectivity Standards Alliance spec) — `lib/covers/CoverCommandQueue.js`, `lib/covers/CoverTahomaActions.js`.
- Covers P3030 (2026-10-25, own implementation, no code copied): Adrian Rockall (AdyRock/com.somfy.tahoma, Homey community topic 35206) — string/number value mismatch lesson (#244, #258, #1626) -> `lib/covers/normalizeDpScalar.js` (stable-v5 gets the decoder fix only).
- Covers P3490 (2026-12-05, own implementation, no code copied): Adrian Rockall (AdyRock/com.somfy.tahoma, Homey community topic 35206, #2764 / #2767 on 13/09/2026) and Freek6952 (#2760): `windowcoverings_state` is a command button, not a status, and must not be left on up/down (or null) once a move ended -> `lib/covers/CoverIdleSettle.js` (idle after the position settled / target reached / travel budget). Exact-couple Tuya cover DP profiles (position, motor state, battery DP) from the zigbee-herdsman-converters sources (Koenkk and contributors; tuya.ts, moes.ts, zemismart.ts, xenon.ts, nova_digital.ts), cross-checked with the ZHA quirks (zha-device-handlers ts0601_cover.py) and tuya-local (make-all, cover action / current_position) -> `lib/covers/CoverCoupleProfiles.js`.
- **Cadabi** (Homey Community topic [160757](https://community.homey.app/t/160757), post 788018, P3029) — tested couple `_TZB210_3zfp8mki` + TS0505B, kept on a single driver (pin test); topic added to the read-only forum scan.
- Covers P3495 (2026-12-05, own implementation, no code copied): same Somfy TaHoma topic 35206 (Freek6952 #2760 up/idle/down feedback, Adrian Rockall #2764 / #2767); zigbee-herdsman-converters (Koenkk and contributors: zemismart.ts ZM25RX-08/30 battery DP13 + DP103, tuya.ts YY-LT500 state DP2 / position DP7 + DP8, moes.ts GM25TEQ-TYZ-2/25 coverPositionInverted). direction Flow token, runtime-adaptive battery DP lock, exact-couple profiles; ZHA, tuya-local and deCONZ checked (no entry for these couples).
- #108 placements (2026-10-04, own implementation): couples and DP layouts from zigbee-herdsman-converters by Koen Kanters and contributors (tuya.ts TOQCB2-80 / TS0601_6gang_switch / GX03, lonsonho.ts TS130F, moes.ts ADCBZI01, rtx.ts ZVG1); 8-byte phase struct layout from valueConverter.phaseVariant2WithPhase (Z2M #18603, #32995) -> `lib/tuya/TuyaPhaseStruct.js`.
- #109/#108 exact-pair drivers and long-name couples (2026-10-04, own implementation): DP layouts and couples from zigbee-herdsman-converters by Koen Kanters and contributors (tuya.ts presence switches _TZE28C1000000_jlbsptkl/jaunkx9g/usmqzgdm and Semicom _TZE200_rgeapp2c, nous.ts D4Z, weten.ts PCI E, zemismart.ts, moes.ts, saswell.ts, onenuo.ts, neo.ts, avatto.ts, manhot.ts, iotperfect.ts) -> drivers/switch_presence_tuya, drivers/panel_switch_cover_tuya, lib/devices/TuyaDpProfileDevice.js, lib/tuya/TuyaDpProfileCodec.js.
- #100 source proposals (2026-10-04, own implementation): ZY-N1 sound sensor DP layout from zigbee-herdsman-converters tuya.ts (Koen Kanters and contributors) and zha-device-handlers PR #5386 (zigpy) -> drivers/sound_sensor_tuya; RGBCW floodlight DPs from Z2M issue #32498 (tigum27, andrei-lazarov); TS0002 startUpOnOff finding from Z2M issue #32627 (lucasbissaro); Zosung TS1201 couple from zha-device-handlers PR #5282.
- Gledopto GL-SPI-206P exact driver and safe-math repairs (2026-10-04, own implementation): DP layout and DP61 colour frame from zigbee-herdsman-converters gledopto.ts (Koen Kanters and contributors) -> drivers/led_controller_spi_tuya, lib/tuya/SpiPixelColour.js.
- PCr2-1 (2026-10-04): SONOFF MINI-ZBRBS (sonoff.ts) and HEIMAN RC-EF-3.0 / HM1RC-2-E (heiman.ts) identifiers from zigbee-herdsman-converters (Koen Kanters and contributors).
- Spec 010 T0 notes (2026-10-04, own words): Homey Apps SDK v3 docs (Athom: app lifecycle, Node.js runtime table, Node 22 upgrade guide), athombv/node-homey-zigbeedriver and athombv/node-zigbee-clusters (Athom), JohanBendz/com.tuya.zigbee (Johan Bendz) -> docs/rules/R22_ARCHITECTURE_SOURCES.md.
- zigbee library backports (2026-10-04, own implementation): Time cluster 0x000A attribute ids from athombv/node-zigbee-clusters #216/#217 (Athom); finite transition duration and dim read-back grace from athombv/node-homey-zigbeedriver 2.2.18 (Athom) -> lib/zigbee/ZigbeeLibBackports.js.
- PCr2-2/PCr2-4 interview facts (2026-10-04): normalized from device interviews shared on the Homey community forum and GitHub issues (JohanBendz/com.tuya.zigbee and dlnraja/com.tuya.zigbee reporters) -> docs/data/interviews; W5 audit tool tools/audit/w5-interview-clusters.js.
- PCr2-2/PCr2-4 interview facts (2026-10-04): normalized from device interviews shared on the Homey community forum and GitHub issues (JohanBendz/com.tuya.zigbee and dlnraja/com.tuya.zigbee reporters); cluster names for 0xFC00 (Philips) from zigbee-herdsman-converters (Koen Kanters and contributors) -> docs/data/interviews, data/native-matrix.json.
- PCr2 #43 Johan PR evaluation (2026-10-04): OWON THS317-ET-TY couple from JohanBendz/com.tuya.zigbee issue #1007 interview and PR #1230 (Jerome) -> drivers/temphumidsensor.
- P2810 placements (2026-10-10, identifiers and interviews only, own wording): JohanBendz/com.tuya.zigbee issues #15, #163, #211, #614, #830, #1013, #1030/#1145, #1035, #1165, #1265/#1366, #1330, #1484 (Johan Bendz and the reporters of those threads, incl. Batch 62/96/105/107 triage); zigbee-herdsman-converters by Koen Kanters and contributors (lonsonho.ts, tuya.ts, hobeian.ts, zemismart.ts); blakadder (Lonsonho QS-Zigbee-D02-TRIAC-2C-LN page); Mariano (Mariano-Github/Edge-Drivers-Beta fingerprints, Livarno TS0505A). Free forum screenshot OCR uses tesseract-ocr (Apache-2.0) as an external tool.
- Daily resume 2026-10-11 (own implementation and wording): forum topic 140352 reports by VicHY (#2246–#2255, MTG075 Flow lag), Peter (#2238/#2239, Smartbutton History), EdP (#2258, AOYAN AY-303Z soil) and Michaelp (#2253, ZG253 TRV) — https://community.homey.app/t/140352; identifiers and DP layouts cross-checked in zigbee-herdsman-converters `hobeian.ts` (CS-201Z with AOYAN AY-303Z/AY-302Z white-labels, ZG-106Z) and `tuya.ts` (TS0222 light sensor, TS0601_thermostat_3) by Koen Kanters and contributors.
- Issue #560 TRV06 (2026-10-18, own wording): artisare (GitHub issue dlnraja/com.tuya.zigbee#560) and zigbee-herdsman-converters tuya.ts TS0601_thermostat_3 (Koen Kanters and contributors); Koenkk/zigbee2mqtt#25093 comments by MichaelHainbach and Jonstep101010 (DP35 fault bitmap, DP102 unconfirmed). bjawzodf/TY0201: Wilhelm Dall (Homey app suggestion 2026-10-17) and Z2M WSD500A. No code copied.
- P2868/P2869 (2026-10-19, own implementation and wording): ZG-101ZD knob behaviour from zigbee-herdsman-converters hobeian.ts and lib/tuya.ts (Koen Kanters and contributors), zha-device-handlers ts004f.py (zigpy), deCONZ smart-knob DDF (dresden elektronik), JohanBendz/com.tuya.zigbee smart_knob_switch (Johan Bendz); RSH-HS03 `_TZE284_9ern5sfh` from Z2M tuya.ts, zigbee-herdsman-converters #10167 (r-e-t-e-p), JohanBendz #1328 (AGabriel) and forum 140352 #2263 (Kizabgd).
- P2870/P2871 (2026-10-19, own implementation and wording): BoundCluster dispatch behaviour from athombv/node-zigbee-clusters (Athom); ERS-10TZBVK-AA / `_TZ3000_4fjiwweb` knob identity from zigbee-herdsman-converters tuya.ts (Koen Kanters and contributors), zha-device-handlers ts004f.py (zigpy) and the deCONZ smart-knob DDF (dresden elektronik).

- P2890 (2026-10-19): the 6-button Tuya scene remote `_TZ3000_nrfkrgf4` / TS0046 was identified thanks to the Zigbee2MQTT project (generic TS0046 six-button definition with single/double/hold per button) and the deCONZ project (a dedicated device file and button map for this exact maker: buttons on endpoints 1 to 6, press type carried by the Tuya OnOff command). Requested by a Homey Pro 2023 user.
- P2910 (2026-10-20, own implementation and wording): `_TZ3000_rco1yzb1` click behaviour from JohanBendz/com.tuya.zigbee #423/#424 (reporters RogerGorissen, Tanjis, fransjvos; maintainer Johan Bendz, Batch 89b) and Zigbee2MQTT `lidl.ts` HG08164 (Koen Kanters and contributors); Flow argument lookup from the Homey Apps SDK v3 docs (Athom). Couples: LoraTap SS6400ZB and Lidl HG06338 from zigbee-herdsman-converters `tuya.ts`/`lidl.ts`; `_TZ3000_5ftkaulg` from zigpy/zha-device-handlers#2090 (amiraizat124) and u236/homed-service-zigbee#146 (yaadyaad); Alecto SMARTCOA10 interview on JohanBendz #977 (Maxjong30201); Nedis CO sensor from the SmartThings Edge driver by Mariano_Colmenarejo (report by Ville_Rahkonen); Lidl strip symptom on JohanBendz #127 (jellelambers, martijnpieters). No code copied.
- P2919 (2026-10-21, own wording): exact native couples read from Homey interviews and device settings posted on JohanBendz/com.tuya.zigbee #190 (HEIMAN SmokeSensor-EF-3.0, interview relayed by Johan Bendz from forum 26439#2296), #284 (Samotech SM311, HenryMD18) and #422 (eWeLight ZB-DL01, keesverruijt). No code copied.
- HEIMAN HM1RC-2-E keyfob (`HEIMAN` / `RC-EF-3.0`, driver `heiman_keyfob`): ids and button meaning from Koenkk/zigbee-herdsman-converters PR #2182 by arnaud-gouder (https://github.com/Koenkk/zigbee-herdsman-converters/pull/2182) and dresden-elektronik/deconz-rest-plugin #3828. Own implementation (P2921).
- HEIMAN HS2WD-E siren (`HEIMAN`/`Heiman` x `WarningDevice`/`WarningDevice-EF-3.0`, driver `heiman_siren`): genBasic dump in Koenkk/zigbee-herdsman-converters #3429 (https://github.com/Koenkk/zigbee-herdsman-converters/issues/3429), Koenkk/zigbee2mqtt #1416, deCONZ DDF #6400 by BabaIsYou (https://github.com/dresden-elektronik/deconz-rest-plugin/pull/6400). Own implementation (P2921).
- P2922 (2026-10-21, own wording): `3A Smart Home DE` / `LXN59-2S7LX1.0` (Zemismart ZW-EU-02) from the Homey interview on JohanBendz/com.tuya.zigbee #575, model confirmed by Zigbee2MQTT (Koenkk/zigbee2mqtt #3905, lostpoint-ru); `iHorn` / `LH02121` motion sensor from the Homey interview on forum 26439#4851. No code copied.

- P2923 (2026-10-21): `_TZE2841000000_8se38w3c` / TS0601 (TZ-ZT01_GA4 long-name variant) added to climate_sensor; DP3 battery_state enum mapping shared with ZT08. Reported by okidoki, Homey Community topic 140352 post #2265 (https://community.homey.app/t/140352/2265); DP layout from Zigbee2MQTT tuya.ts TZ-ZT01_GA4 (Koenkk).

## P2930 — WiFi/local and protocol versions (2026-10-21)
- **make-all/tuya-local** (Jason Rumney, MIT, commit 95300d05ac) — product_id → DP facts extracted by our own script; source config recorded per product.
- **jasonacox/tinytuya** (MIT) — protocol 3.1–3.5 and the 3.22 alias, wizard export format.
- **codetheweb/tuyapi** (MIT) — CONTROL_NEW / DP_QUERY_NEW for 3.4+.
- **rospogrigio/localtuya, xZetsubou/hass-localtuya** (GPL-3.0, study only) — single-client limit, sub-device cid.
- **PlusPlus-ua/ha_tuya_ble** — BLE protocol versions (documentation only).
- **Koenkk/zigbee-herdsman-converters** (MIT) — EF00 command ids, appVersion layout.
Details: `docs/knowledge/WIFI_LOCAL_PROTOCOLS_P2930.md`.
- **zigpy/zha-device-handlers** (Apache-2.0) and **dresden-elektronik/deconz-rest-plugin** (BSD-3) — Tuya time answer / MCU version behaviour (P2933, own code).

- P2932 port (2026-10-21) of master P2919/P2922/P2923, exact sourced couples only: `Samotech`/`SM311` and `eWeLight`/`ZB-DL01` -> dimmer_1_gang (Homey interviews on JohanBendz/com.tuya.zigbee #190/#284/#422); `3A Smart Home DE`/`LXN59-2S7LX1.0` -> switch_2gang (JohanBendz #575, Koenkk/zigbee2mqtt #3905); `iHorn`/`LH02121` -> slim_motion_sensor (forum 26439#4851); `_TZE2841000000_8se38w3c`/TS0601 -> climate_sensor with DP3 battery_state enum (forum 140352#2265 okidoki, Zigbee2MQTT tuya.ts TZ-ZT01_GA4 by Koenkk). Own wording, no code copied.
- P2932 (2026-10-21) OTA audit, own implementation: Tuya EF00 MCU OTA frame layout from Koenkk/zigbee-herdsman `src/zspec/zcl/definition/cluster.ts` (manuSpecificTuya 0x12-0x15); image index and SHA512 from Koenkk/zigbee-OTA `index.json`; provider and validation order compared with zigpy `zigpy/ota/providers.py`; Tuya MCU serial OTA 0x0A/0x0B from Tuya developer docs (MCU standard protocol, "MCU OTA Update"); Homey SDK "Zigbee Firmware Updates" for the server role and manifest rules.
- Aqara DJT11LM vibration sensor (`LUMI` / `lumi.vibration.aq1`, driver `vibration_sensor`, native Closures 0x0101 attributes 0x0055 event, 0x0503 angle, 0x0505 strength): attribute meaning from Koenkk/zigbee-herdsman-converters `src/lib/lumi.ts` (`lumi_vibration_analog`, DJT11LM in `src/devices/lumi.ts`) and the ZHA xiaomi vibration quirk (zigpy/zha-device-handlers). Optional overlay, own implementation (P2934).

- P2951 (2026-10-21) `_TZ3000_dfgbtub0` / `TS0042` → `button_wireless_2` (2-button wireless): identity from Koenkk/zigbee-herdsman-converters `src/devices/tuya.ts` (TS0042 whitelabel Marmitek Push_LO), blakadder/zigbee Eardatek ESW-0ZAC-EU, JohanBendz/com.tuya.zigbee `wall_remote_2_gang`. The sacred `_TZ3000_dfgbtub0`/TS0044 couple stays on `button_wireless_4` (forum 156967#12); TS0042 was matched by no driver before. Fingerprints only; own code.

## Knowledge base sources (P-KB)
Facts (ids, DP numbers, model names) indexed with commit-pinned links; no prose or code copied. Full list and licences: `docs/knowledge/KB_SOURCES.md`.
- **Koenkk** — zigbee2mqtt.io docs (GPL-3.0), zigbee-herdsman-converters (MIT), zigbee-OTA index
- **zigpy** — zha-device-handlers (Apache-2.0); **dresden-elektronik** — deCONZ DDFs (BSD-3-Clause); **blakadder** — zigbee templates (MIT)
- **make-all** — tuya-local (MIT); **jasonacox** — tinytuya (MIT); **rospogrigio** — localtuya (GPL-3.0); **JohanBendz** — com.tuya.zigbee (GPL-3.0)
- **Athom** — node-zigbee-clusters, Homey Apps SDK docs; **Tuya** — developer docs (MCU/Zigbee serial protocol)
- P2970 (2026-10-24) Beca BAC-006AZB fan-coil thermostat (`_TZE204_dzuqwsyg` / `TS0601`, sibling `_TZE200_dzuqwsyg`) moved to `wall_thermostat` with a BAC-002 DP profile (DP16 setpoint in whole °C, DP4 preset, DP101 schedule blob): reported by Umberto Maffii (Homey app store suggestion); DP meanings from Koenkk/zigbee-herdsman-converters `src/devices/tuya.ts` (BAC-002-ALZB, whitelabel Beca BAC-003) and Koenkk/zigbee2mqtt discussion #25308 (BAC-006AZB identity). Own code.
- P2971 (2026-10-24) Issue #560 TRV06 `_TZE200_rxq4iti9` "No active query method available" / "0/12 queries sent": diag by artisare (GitHub issue dlnraja/com.tuya.zigbee#560). Single query-all Tuya 0x03 dataQuery fallback (empty payload per Tuya MCU serial protocol and zigbee-herdsman `manuSpecificTuya.dataQuery`), never sent after a sleepy skip. Own code.
- P2972 (2026-10-24) payload normalizer (COBS per Cheshire & Baker, "Consistent Overhead Byte Stuffing", IEEE/ACM ToN 1999; hex/base64/length-prefixed/BE-LE) and rain DP decoder: RB-SRAIN01 DP layout from Koenkk/zigbee-herdsman-converters `src/devices/tuya.ts`; legacy TS0601 layout from issue #326. Own code.
- P2974 (2026-10-24) port of master P2919/P2921/P2923/P2925 HEIMAN work: `HEIMAN`/`RC-EF-3.0` keyfob moved from button_emergency_sos to the dedicated `heiman_keyfob` (IAS ACE arm/disarm/emergency; ids from Koenkk/zigbee-herdsman-converters PR #2182 by arnaud-gouder and deCONZ #3828), `HEIMAN`/`Heiman` x `WarningDevice`/`WarningDevice-EF-3.0` -> `heiman_siren` (ZHC #3429, Z2M #1416, deCONZ DDF #6400 by BabaIsYou), `HEIMAN`/`SmokeSensor-EF-3.0` -> smoke_detector_advanced (Homey interview on JohanBendz/com.tuya.zigbee #190, forum 26439#2296); IAS ACE bound cluster now hands frames to zigbee-clusters (Athom) so arm/emergency reach the handlers. Own code.
- P3010 (2026-10-24) Zigbee2MQTT Sep–Oct 2026 upstream couples, additive (Koenkk/zigbee-herdsman-converters): `_TZE200_gt1gge3x` rain_sensor (PR #13340, jomders), `_TZE284_uqzwwjas`/`_TZE284_zeeqkb0p` smoke_sensor2 + DP15 battery % (avatto ZSD20, PR #13187, alblcl), `_TZ3000_w5s3mbyn` switch_1gang, `_TZ3210_mldzab8w` curtain_motor, `_TZ3008_avdpejns` smartplug; Mowe MW811D/MW794Z/MW815R (PRs #13132/#13209/#13130), ECODO PSL-24V/GU10/ECD-48V-MGT (PRs #13179/#13170/#13172) by Kenny Roger, Ledisons LDN22 (PR #13141, TheLexus), LUUMR 10010339 (PR #13243, Kai Stian Olstad). rain_sensor layout matcher fixed (substring containsCI instead of array includesCI) so the ZG-223Z and RB-SRAIN01 layouts are reachable.
- P3014 (2026-10-24) one driver per couple (owner decision): TS0049 `_TZ3000_cjfmu5he`/`_TZ3000_mq4wujmp` (Moes ZWV-YC, Koenkk/zigbee-herdsman-converters `src/devices/moes.ts`) and `_TZ3000_kz1anoi8` (Haozee HZ-WT02, `src/devices/tuya.ts`) stay on water_valve_garden only (curated removal recorded for smart_garden_irrigation_control); stable: `_TZE284_la2c2uo9` already single-owner (dimmer_1_gang_tuya), guarded by a test.
- P3015 (2026-10-24) caseless kept drivers + runtime catalogue fix: TS0049 Moes ZWV-YC `_TZ3000_cjfmu5he`/`_TZ3000_mq4wujmp`/`_TZ3000_5af5r192`/`_TZ3000_ogjpfoyn` (Koenkk/zigbee-herdsman-converters `src/devices/moes.ts`, commit eb823146c7) and Haozee HZ-WT02 `_TZ3000_kz1anoi8` (`src/devices/tuya.ts`) on water_valve_garden with canonical/lower/UPPER forms; `lib/tuya/fingerprints.json` entries that pointed these ids to motion_sensor/climate_sensor/device_plug_smart now point to the compose owner, shards rebuilt; `TuyaNormalizer.normalize` strips zero-width chars. `_TZ3000_5af5r192` forms removed from climate_sensor (no hardware source; Z2M lists it only as the Moes TS0049 valve), curated so bots do not re-add.
- P3017 (2026-10-24) unknown commands + method chains: decoders from JohanBendz/com.tuya.zigbee#619 (`_TZ3210_cwamkvua` TS0202 DP101 press / DP102 dark-bright), private Tuya commands from Koenkk/zigbee-herdsman-converters `src/lib/tuya.ts` (eb823146c7) and zigpy/zha-device-handlers tuya quirks (1d6598c32a, TSN dedup, rotate stop); DP-name catalogue from Z2M tuyaDatapoints; fallback/polling/magic/time-sync methods studied in deCONZ, tuya-local, localtuya, tinytuya, kkossev Hubitat (ideas only), SmartThings Edge, ioBroker, Domoticz, Tasmota, ESPHome — all rewritten (docs/knowledge/KB/CROSS_APP_METHODS.md).
- P3019 (2026-10-24) coverage review: ZS-SF00 decoder rewritten from Koenkk/zigbee-herdsman-converters `src/devices/tuya.ts` (@1c90116); sinxpbrl DP2/DP6/DP7/DP101/DP102 from the Tuya schema posted by YoshiWalsh in Koenkk/zigbee2mqtt#31445 (reported by wiwill61) and JohanBendz/com.tuya.zigbee#1504 (martinheie-ui); TS004F 0x8004 mode from Z2M and ZHA `TuyaSmartRemoteOnOffCluster`; cluster 0x1888 checked against ZHA `TuyaZB1888Cluster` (PR #2592, TheJulianJES). All rewritten.
- P3018 (2026-10-24) every DP + every endpoint: per-couple DP names and value converters harvested from Koenkk/zigbee-herdsman-converters `src/devices/*.ts` tuyaDatapoints (MIT, commit cff1de4731; facts only — tokens like div:10 / trueFalse / lookup, decoder rewritten in lib/zigbee/DpCatalogDecoder.js); ZHA quirk DP numbers from zigpy/zha-device-handlers (Apache-2.0, 1d6598c32a); ZCL scaling (measuredValue/100, lux = 10^((v-1)/10000)) from the ZCL specification. air_purifier_soil DP5 ÷10 per Z2M TS0601_soil. Own code (docs/knowledge/KB/DP_ENDPOINT_COVERAGE.md).
- P3021b (2026-10-24) task:next-02 guard on stable-v5: #1501/#1502/#1503/TH01Z (JohanBendz develop-0.4 notes, already ported in bc94147c8d / ba7e104682) now covered by test/critical/p3021b-next02-ports.test.js.
- P3011 port (2026-10-24, P3020): includesCI(array,value) misuse fixes from master f7dc12b775 (contact DP-only default inversion per Z2M hobeian.ts ZG-102ZL, TS0601_soil DP5 raw °C for oitavov2 per Z2M tuya.ts, OTA index manufacturerName string-or-array, radar stuck-check + TS004F containsCI). P3012/P3013 kept master-only (fingerprint-data cleanup and dedicated drivers).

## GitHub issue reporters (P3020, 2026-10-24)

Reporters of dlnraja/com.tuya.zigbee issues not credited elsewhere in this file. Their reports (logs, fingerprints, symptoms) fed fixes and locks; issue numbers listed for traceability.

- @askseb — #30, #31
- @avanderwulp — #417
- @azkysmarthome — #126
- @bartagergely — #94
- @clementloridan — #198
- @cristianoisaac — #168, #169, #206
- @csmobiel — #101
- @dalobalo — #161, #162
- @DaPicardos — #328, #355, #360, #363, #367, #371, #378, #383, #388
- @DAVID9SE — #121
- @denis-papin — #571
- @Didiervu91 — #75
- @djfry134 — #92
- @Domingoso — #135, #275
- @draqlek — #554
- @DVMasters — #98
- @edwinvdp — #570
- @elgato7 — #117, #122
- @Ernst02507 — #113
- @eskilask-maker — #89, #107, #109
- @fcarrozzo — #99
- @finnamu — #513, #516
- @ftrueck — #338
- @gfi63 — #26, #27, #33, #108
- @gore- — #35
- @GXA064 — #25
- @Haellos07 — #77
- @HiepSVG — #547, #550
- @JeffreyOtten1234 — #95
- @jocke-sve-62 — #76
- @john1v — #188, #193, #194
- @johnx1971 — #165
- @kikosenra — #546
- @kircuvaloglu — #34
- @kodalissri — #28, #29, #32
- @kringloper — #324
- @l-i-n-k — #24
- @laborhexe0210 — #37
- @Lalla80111 — #114, #115, #124, #137, #314, #316, #333, #506, #559
- @late4marshmellow — #163, #164
- @luuk0412-wq — #23
- @MarceloSilvaLeite — #19, #20, #21, #536
- @migueleap — #540, #541, #542, #543, #544, #545, #551, #552, #553
- @MitchV94 — #129
- @mjolink — #96
- @Necka44 — #93
- @neeerd — #549
- @Nespouique — #531
- @NoroddH — #97
- @Patrickske1 — #79
- @PDominikPL — #305, #308, #331, #332
- @pemikalsen-sudo — #184, #302
- @pjmpessers — #102, #103, #104, #105
- @Pollepa — #110
- @Rickert1993 — #44
- @RidderGH — #420
- @ronaldbok — #172
- @rsalinger — #22
- @salvagr — #533
- @sinan92 — #43
- @Snacker80 — #183
- @snorro80 — #91
- @sondregjessing-blip — #428
- @speerke — #329
- @squizzeak — #424
- @Ssssneak — #170
- @stephanmaastricht — #511
- @Tauno20 — #127
- @telenut — #80
- @tencoo — #200
- @theunissendave — #88
- @tjoepatjoep — #260, #312
- @tknapstad — #78
- @vbesteiro — #171
- @Verectra — #87
- @vikinos — #276
- @vladivdv-bot — #317
- @Wuma68 — #128, #173, #174, #548
- @xDMcGee — #532
- @xSondreBx — #82, #83
- P3018b (2026-10-24) one couple = one driver: 21 TS0601/7016 couples that two drivers served now have one owner each, chosen from the exposes in Koenkk/zigbee-herdsman-converters (commit cff1de4731): HOBEIAN ZG-223Z rain `src/devices/hobeian.ts` → rain_sensor; Tuya DP dimmers `_TZE200_4mh6tyyo`/`_TZE204_dcnsggvz`/`_TZE204_9qhuzgo0` (`tuya.ts`) and AVATTO ZDMS16-1 `_TZE204_5cuocqty` (`avatto.ts`) → dimmer_1_gang_tuya; covers `_TZE200_bjzrowv2`/`_TZE284_r3szw0xr` and KnockautX PIMS3028 `_TZE200_eqpaxqdv` → curtain_motor; Nous SZ-T04 `_TZE200_locansqn` (`nous.ts`) → lcdtemphumidsensor; smoke `_TZE200_ntcy3xu1` → smoke_sensor2; Semicom panel `_TZE200_rgeapp2c` → panel_switch_cover_tuya; `_TZE200_zl1kmjqx` temp/humidity → lcdtemphumidsensor_3; WETEN PCI E `_TZE204/284_6fk3gewc` (`weten.ts`) → wall_switch_1gang_1way; Tongou TOQCB2-80 `_TZE204/284_mrffaamu`, `_TZE284_9xstqowh` → smart_breaker; Nous D4Z `_TZE204/284_loejka0i` → energy_meter_3phase; HOBEIAN ZG-205Z/A `CK-BL702-MWS-01(7016)` (`hobeian.ts`, ZHA `tuya_motion.py`) off vibration_sensor. Siterwell GS361A-H04 `_TYST11_jeaxp72v` / zigbeeModel `eaxp72v` (`siterwell.ts`) placed on device_radiator_valve. TS130F `_TZ3000_cet6ch1r` EP2 0x0102 = "to close" calibration per Z2M `src/lib/tuya.ts` cover_options (EP1 to_open / EP2 to_close, time ÷10 s); listened passively. All rewritten, recorded in curated-couple-removals + couple pins.
- P3018b soil (2026-10-24): real Zigbee soil sensors moved to soil_sensor from generic drivers — Tuya TS0601_soil `_TZE200_9cqcpkgb`, TS0601_soil_3 `_TZE284_33bwcga2`/`_TZE284_3urschql` (GIEX GX06)/`_TZE284_ap9owrsa`/`_TZE284_nhgdf6qr` (GIEX GX04)/`_TZE284_wckqztdq`, Arteco ZS-300Z/302Z/304Z `_TZE284_k7p2q5d9`/`_TZE284_65gzcss7`/`_TZE284_yzr43ayq` (Koenkk/zigbee-herdsman-converters `src/devices/tuya.ts`, cff1de4731). Facts only, rewritten.
- P3018b DP sources (2026-10-25, own parsers, facts only — no code copied): per-quirk Tuya DP ids, attribute names and scalings from zigpy/zha-device-handlers (Apache-2.0, commit 1d6598c32a, `zhaquirks/**` QuirkBuilder chains and `dp_to_attribute` tables) and Tuya dpid/item/scaling rows from the dresden elektronik deCONZ REST plugin DDF files (BSD-3-Clause, commit a4c17adfa0, `devices/**/*.json`). They only fill DPs or converters Zigbee2MQTT (Koen Kanters and contributors) does not document for the exact couple.

## Daily KB refresh 2026-10-25 (ideas and leads, no code copied)
- **bkbartk** — Tuya fan optimistic/typed-default write idea, [esphome/esphome#18525](https://github.com/esphome/esphome/pull/18525)
- **make-all/tuya-local contributors** (ozgurclcc PR #6308, surfnterd PR #6067 and others in 7169307…c6ea798) — Wi-Fi product ids and the signed RSSI byte rule (commit 0002e83), Wi-Fi leads only
- **Koenkk/zigbee-OTA** — OTA index checked at df5e8e1 (no new image)

## Reports and automation (P3069, 2026-10-26) — ideas only, written in our own words
- **GitHub** — the job summary feature (`$GITHUB_STEP_SUMMARY`) and its docs gave us the "one short page per run" format.
- **The Renovate and Dependabot maintainers** — their PR bodies taught us to fold long detail into collapsed blocks and keep the top short.
- **rhysd (actionlint)** — static checks for every workflow; our hygiene and report ratchets follow the same "fail only on new debt" spirit.
- **The Homey Community forum moderators and the Zigbee2MQTT / ZHA trackers** — their habit of linking to a post instead of pasting it is
  the rule our reports now follow: ID, link, author, then a summary in our words (`scripts/lib/report-writer.js`).
- **GitHub Actions docs (concurrency groups)** — the one-running, one-waiting rule behind our Node 22 setting: pushes let the running job finish, PRs still cancel (`docs/knowledge/CI_CONCURRENCY.md`).
- No code was copied from these projects; the helper and the ratchet (`scripts/ci/report-structure-ratchet.js`) are our own.

- ncw88jfq LCD port (2026-10-27, own wording): Wilhelm Dall (Homey store suggestion, _TZ3210_ncw88jfq TS0201 single-endpoint LCD with empty temperature/humidity) and zigbee-herdsman-converters tuya.ts (Koen Kanters and contributors, TS0201 humidity x10 list).

## Compose-faithful app.json resync (P3086, 2026-10-27) — idea only, no code copied
- **Athom BV, homey CLI (`homey/lib/HomeyCompose.js`)** — the list of compose placeholders the composer replaces ({{driverId}}, {{driverPath}}, {{driverAssetsPath}}, {{driverName}}); `scripts/maintenance/sync-appjson-zigbee.js` now applies the same substitution, written in our own code.

## #585 wrong-driver couples (P3131, 2026-11-01) — fingerprint facts only, no code copied
- **Koenkk, zigbee-herdsman-converters (`src/devices/tuya.ts`)** — hardware identity used to keep each couple on its right driver: `_TZ3000_46vasa5h` TS011F 2-gang wall outlet (double_power_point_2), `_TZ3000_cehuw1lw` TS011F/TS0121 plug (smartplug; on stable-v5 it moves there from button_wireless_plug), `_TZE284_xpq2rzhq` TS0601 human presence sensor (presence_sensor_radar), `_TZ3000_dfgbtub0` TS0042 Marmitek Push_LO 2-button (button_wireless_2).
## #585 wrong-driver couples (P3129 -> corrected by P3131, 2026-11-01) — fingerprint facts only, no code copied
- **Koenkk, zigbee-herdsman-converters (`src/devices/tuya.ts`)** — hardware identity used to keep each couple on its right driver: `_TZ3000_46vasa5h` TS011F 2-gang wall outlet (double_power_point_2), `_TZ3000_cehuw1lw` TS011F/TS0121 plug (smartplug), `_TZE284_xpq2rzhq` TS0601 human presence sensor (presence_sensor_radar), `_TZ3000_dfgbtub0` TS0042 Marmitek Push_LO 2-button (button_wireless_2; TS0044 on button_wireless_4 is a user-attested couple, P2293). P3129 had wrongly listed dfgbtub0 under TS0043/button_wireless_3; P3131 removes it.

- P2936 cross-research (2026-11-01): exact couples placed from user evidence confirmed by public references (fingerprints only, own code, no copied converter logic): _TZE204_0hhou4yj/TS0601 → climate_sensor (github.com/Koenkk/zigbee-herdsman-converters/blob/7462b541b367c301057aee995e6e6756e5f7e985/src/devices/tuya.ts#L22073).

- **SSOT couple-sources ledger (P3136)** - `data/ssot/couple-sources.json` records, per exact mfr+pid couple, links to the sources that confirm it: Koenkk/zigbee-herdsman-converters (`src/devices/tuya.ts` fingerprints and whiteLabel entries), zigpy/zha-device-handlers (`zhaquirks/tuya` signatures) and JohanBendz/com.tuya.zigbee (driver listings, read-only). Only ids, model and vendor names are recorded; no code copied.
- **zigpy/zha-device-handlers #1746 / PR #2288** (evlo, MattWestb, javicalle, TheJulianJES, cordvision, Rojoss) - TS0042 signatures for `_TZ3000_dfgbtub0` and `_TZ3000_5e235jpa`, the 0xFD press-type mapping and the no-bind battery rule, recorded as facts in `data/ssot/curated-facts.json` (P3136b). No code copied.
## #585 runtime hints (P3134, 2026-11-01) — fingerprint facts only, no code copied
- **Koenkk, zigbee-herdsman-converters (`src/devices/tuya.ts`)** — model ids used for the corrected hints: `_TZ3000_46vasa5h` TS011F, `_TZ3000_cehuw1lw` TS011F/TS0121, `_TZE284_xpq2rzhq` TS0601, `_TZ3000_dfgbtub0` TS0042.

- P3134 couple-removal guard: scripts/ci/couple-removal-guard.js + validate.yml step; a maker leaving a driver must keep every source-confirmed pid (data/kb/couples.json, reviewed duals) matched (#585, per exact couple).
- P3134 removal evidence (t730u): scripts/maintenance/couple-removal-evidence.js gathers Z2M/ZHA/deCONZ/Blakadder/Hubitat/Johan/forum/diags/git history/sibling pids into data/couple-removal-evidence.json; the guard (pre-push + validate.yml) blocks a removal without an entry. Rules: docs/rules/COUPLE_REMOVAL_EVIDENCE.md. _TZ3000_dfgbtub0|TS0044 marked unverified (forum 156967#12 lists TS0044 as _TZ3000_wkai4ga5).
- P3146 forum-table artifacts: forum 156967#12 and 150690#1 tables were cross-multiplied by the harvester. Removed per exact couple with evidence: _TZ3000_dfgbtub0|TS0044 (button_wireless_4), _TZ3000_wkai4ga5|TS0042 (button_wireless_2), _TZ3000_gbm10jnj|TS0044 (button_wireless_4). Kept the real couples dfgbtub0|TS0042 (button_wireless_2, Blakadder Eardatek ESW-0ZAC-EU), wkai4ga5|TS0044 (scene_switch_4, Rob_G interview 89271#653), gbm10jnj|TS0043 (button_wireless_3). New scan: scripts/maintenance/forum-table-crossproduct-scan.js. Thanks SunBeech, Relax_swe and Rob_G.
- P3190 _TZE2xx_iwn0gpzz|TS0601 moved climate_sensor -> power_meter (Tuya SPM01V2.5): Zigbee2MQTT/zigbee-herdsman-converters tuya.ts (DP map + polling, #30506), deCONZ devices/tuya/_TZE284_iwn0gpzz_energy_meter.json, make-all/tuya-local. Evidence in data/couple-removal-evidence.json.
- P3252 wrong-class moves (KB daily 2026-11-03): `_TZE200_ojzhk75b|TS0601` to wall_dimmer_tuya (Zigbee2MQTT/zigbee-herdsman-converters tuya.ts TS0601_dimmer_1_gang_1, JohanBendz/com.tuya.zigbee wall_dimmer_tuya), `_TZE200_wzk0x7fq|TS0601` to vibration_sensor (zigbee-herdsman-converters hobeian.ts ZG-102ZM), `_TZE284_qoi1aqxg|TS0601` to curtain_motor (zigbee-herdsman-converters moes.ts FWJZCEH18A001).
- P3254 GitHub reply-language rule (all GitHub replies in English) requested by dlnraja.
- P3191 _TZE2xx_wbhaespm|TS0601 moved climate_sensor -> smart_breaker (SUTON STB3L-125-ZJ): zigbee-herdsman-converters tuya.ts, zigpy/zha device test tze204-wbhaespm, zha-device-handlers ts0601_power.py. Evidence in data/couple-removal-evidence.json.
- P3192 _TZE284_aao3yzhs|TS0601 battery 0 %: DP15 zero ignored while DP14 battery_state is not low. Sources: zigpy/zha-device-handlers #4288, #4519, #5126 (quirk uses DP15), Zigbee2MQTT #26215, deCONZ DDF (DP14 lowbattery). Thanks to the reporters.
- P3193 deCONZ DDF reader: dresden-elektronik/deconz-rest-plugin devices/tuya DDF files (read-only, per-path cursor). Thanks to the deCONZ contributors.
- P3194 test hygiene: mkdtemp dirs in p2920/p2437/p3048/p3019d tests removed on exit.

## Pairing reports (P3200, 2026-11)

- hogseto (GH#581): `_TZ3000_yupc0pb7` / TS0201 listed but Unknown — exposed couples dropped by publish compaction.
- stephanmaastricht (GH#584): `_TZE284_awepdiwi` / TS0601 soil sensor, diag 8742e6bd.
- oletorv (GH#598): `_TZE284_9ern5sfh` / TS0601 LCD sensor, interview from Homey Self-Hosted + Bridge showing the node serves only 0, 4, 5, 0xED00, 0xEF00 (P3204: owner moved to lcdtemphumidsensor_3 so pairing binds only clusters the node has).

## Driver continuations (P3206 port, 2026-11-02) — facts only, no code copied
- Homey SDK Zigbee docs (exact manufacturerName/productId matching) and the Homey community thread t/51187
  (no productId wildcard) — basis for "no fallback driver" and for continuation drivers.
- Forum/GitHub reporters of #584, #581, #598 and the kb-compaction-losses couples — couples kept in the payload.
- P3238 (2026-11-02): CI gate scripts/ci/driver-signature-dup-gate.js — new driver with identical class+capabilities rejected unless a registered continuation or publish-hold driver; existing duplicates baselined. Test p3238.
- P3244 (2026-11-02) Issue #560 TRV06 `_TZE200_rxq4iti9`: artisare (GitHub issue dlnraja/com.tuya.zigbee#560) reported the setpoint and temperature stuck on whole degrees ("should be 21.3 / 21.7"). The earlier 1 °C snap was reverted to a 0.5 °C default learned per device from the setpoint echo. Sources: zigbee-herdsman-converters tuya.ts TS0601_thermostat_3 (Koen Kanters and contributors, setpoint step 0.5, DP4/DP5 divideBy10) and zha-device-handlers tuya_trv.py (tenths). Own code, nothing copied.
- P3223 (2026-11-02): lead/KB writers and the dual-couple audit read driver chains through DriverContinuations (firstNonFull / rootOf) — internal wiring, no new couples.
- P3227 (2026-11-02): zero-parasite packing plan (report only) — sources: data/kb, diag-ids, sacred-keep, P3055 attestations, mfs_db; rule 3 of DRIVER_CONTINUATIONS.md.
- P3228 (2026-11-02): climate_sensor_2 continuation (271 TS0601-only strong-sourced mfrs), held and folded back into climate_sensor while held — sources: data/kb, diag-ids, sacred-keep, P3055 attestations; rules 1-3 of DRIVER_CONTINUATIONS.md.
- P3229 (02/11/2026): climate_sensor_2 zero perte à la release — continuation réduite aux 3 fabricants dont le seul couple sourcé (toutes sources, mfs_db inclus) est TS0601 ; les continuations sont repliées avant compaction et re-séparées après à la release (budget inchangé) ; test p3229 release-loss = 0 pour chaque continuation tenue. Sources : data/mfs_db.json, couples sourcés, fixture Test package.
- P3236 (02/11/2026): toutes les continuations (climate_sensor_2, curtain_motor_2) aliasent leurs propres cartes flow vers les handlers du driver racine (ContinuationFlowAlias.contCardId, règle de nommage testée) ; test p3236
- P3233 (02/11/2026): curtain_motor_2 continuation — 2 fabricants (_TZE200_eegnwoyw, _TZE200_cpbo62rn) dont le seul couple sourcé (toutes sources, mfs_db inclus) est TS0601, tenue (hold) ; cartes flow propres aliasées vers le code racine (lib/drivers/ContinuationFlowAlias) ; test p3233
## Dynamic adaptation (P3207, 2026-11)

- oletorv (GH#598): `_TZE284_9ern5sfh` / TS0601 "Unable to connect" — bindings on clusters the node lacks; led to runtime, descriptor-gated bindings for all drivers.
- P3213: diag Log ID backfill + metering silence watchdog — thanks to the reporters of Homey diags fb5be1fe, 8742e6bd, c05db40d (Peter), af98752d, 6eabd9c4 (Michaelp); refs Z2M/ZHA metering & Tuya dataQuery.
- P3212 (2026-11-02): Saswell SEA801 TRV DP profile + fingerprints — Koenkk/zigbee-herdsman-converters saswell.ts
- P3213b (2026-11-02): MFR-ENSURE no longer persists driver manifest[0] placeholder (_TZE200_pay2byax on TS0203, diag c05db40d); MTG radar DP113/115/116 mapped per Z2M MTG075-ZB-RL (diag af98752d, VicHY). Source: Koenkk/zigbee-herdsman-converters tuya.ts.
- P3218 (2026-11-02): Moes SFL02 TS0601 switch fingerprints — Koenkk/zigbee-herdsman-converters moes.ts
- P3220 (2026-11-02): ZG-204ZX DP109 temperature_unit °F→°C — Koenkk/zigbee-herdsman-converters hobeian.ts
- P3237 (2026-11-02): deprecated (ids kept) device_plug_energy_monitor and sensor_lcdtemphumidsensor_temphumidsensor — no couple of their own; every sourced couple attributed to them (data/mfs_db.json sacredCouples) is owned by another driver compose. Pattern: Athom `deprecated` driver flag (apps.developer.homey.app). Test p3237.
- P3238 (2026-11-02): CI gate scripts/ci/driver-signature-dup-gate.js — new driver with identical class+capabilities rejected unless a registered continuation or publish-hold driver; 225 existing drivers baselined. Test p3238.
- P3239 (2026-11-02): contact_sensor_2 held continuation — lumi.sensor_magnet / lumi.sensor_magnet.aq2 (6 spellings), whose only sourced couple among contact_sensor pids is TS0203 (data/mfs_db.json + sourced-couple corpus), moved with short pids TS0203/TY0203/DS01 (-228 combos). Test p3239.
- hogseto (GH#581): humidity 10x too low (4.27 % vs 42.7 %) on drivers bypassing the x10 quirk — P3245 shared ZclHumidityScale.
- P3243 (2026-11-02): CI learnings of 02/11 — full Node 22 suite incl. test/critical in pre-push + CI (tools/ci/mocha-flaky-retry.js: stale .homeybuild/build cleaned, --expose-gc, one isolated retry for the P2914/P3065 heap-flake allowlist, also in node-test-strict); scripts/ci/manifest-budget.js (app.json bytes, drivers, never-published, combos, P3227 parasite count; ratchet budget config/ci/manifest-budget.json) in ci-self-check + publish workflows; publish-hold-bisect records the Athom manifest-size-limit hypothesis (any never-published driver refused alone) + manifest trend + bounded learning ledger (P3097); scripts/ci/chain-route-new-couples.js in safe-auto-commit routes new mfrs of a full root to firstNonFull (P3206/P3223). Patterns: GitHub Actions docs, Mocha retries idea (mochajs), Athom app store limits question forum 161681. Test p3243.
- P3246 (2026-11-02): diy_custom_zigbee generic fallback — 18 coordinator/gateway productIds (ConBee/RaspBee/SLZB/ZigStar/ZZH/CC2531/Hue bridge…) with no sourced couple removed (coordinators never join Homey as end devices); generic DIY ids and all 306 mfrs kept, universal_zigbee untouched (generic TS ids). -5508 combos. Test p3246.
- P3243b/c (2026-11-03): hook git env (GIT_DIR/GIT_WORK_TREE...) stripped for the full suite (pre-push env -u, mocha root hook, runners) — test fixtures had written core.bare/core.worktree and commits into the shared repo; post-Test write-back changelog names subject items + P/GH refs instead of a vague family line (P3075). Tests p3243b, p3243c.
- hogseto (GH#581): humidity 10x too low on drivers bypassing the x10 quirk — P3245 shared ZclHumidityScale.
- P3223 (2026-11-02): lead/KB writers and the dual-couple audit read driver chains through DriverContinuations (firstNonFull / rootOf) — internal wiring, no new couples.
- P3227 (2026-11-02): zero-parasite packing plan (report only) — sources: data/kb, diag-ids, sacred-keep, P3055 attestations, mfs_db; rule 3 of DRIVER_CONTINUATIONS.md.
- P3228 (2026-11-02): climate_sensor_2 continuation (271 TS0601-only strong-sourced mfrs), held and folded back into climate_sensor while held — sources: data/kb, diag-ids, sacred-keep, P3055 attestations; rules 1-3 of DRIVER_CONTINUATIONS.md.
- P3229 (02/11/2026): climate_sensor_2 zero perte à la release — continuation réduite aux 3 fabricants dont le seul couple sourcé (toutes sources, mfs_db inclus) est TS0601 ; les continuations sont repliées avant compaction et re-séparées après à la release (budget inchangé) ; test p3229 release-loss = 0 pour chaque continuation tenue. Sources : data/mfs_db.json, couples sourcés, fixture Test package.
- P3236 (02/11/2026): toutes les continuations (climate_sensor_2, curtain_motor_2) aliasent leurs propres cartes flow vers les handlers du driver racine (ContinuationFlowAlias.contCardId, règle de nommage testée) ; test p3236
- P3233 (02/11/2026): curtain_motor_2 continuation — 2 fabricants (_TZE200_eegnwoyw, _TZE200_cpbo62rn) dont le seul couple sourcé (toutes sources, mfs_db inclus) est TS0601, tenue (hold) ; cartes flow propres aliasées vers le code racine (lib/drivers/ContinuationFlowAlias) ; test p3233
## Dynamic adaptation (P3207, 2026-11)

- oletorv (GH#598): `_TZE284_9ern5sfh` / TS0601 "Unable to connect" — bindings on clusters the node lacks; led to runtime, descriptor-gated bindings for all drivers.
- P3213: diag Log ID backfill + metering silence watchdog — thanks to the reporters of Homey diags fb5be1fe, 8742e6bd, c05db40d (Peter), af98752d, 6eabd9c4 (Michaelp); refs Z2M/ZHA metering & Tuya dataQuery.
- P3212 (2026-11-02): Saswell SEA801 TRV DP profile + fingerprints — Koenkk/zigbee-herdsman-converters saswell.ts
- P3213b (2026-11-02): MFR-ENSURE no longer persists driver manifest[0] placeholder (_TZE200_pay2byax on TS0203, diag c05db40d); MTG radar DP113/115/116 mapped per Z2M MTG075-ZB-RL (diag af98752d, VicHY). Source: Koenkk/zigbee-herdsman-converters tuya.ts.
- P3218 (2026-11-02): Moes SFL02 TS0601 switch fingerprints — Koenkk/zigbee-herdsman-converters moes.ts
- P3220 (2026-11-02): ZG-204ZX DP109 temperature_unit °F→°C — Koenkk/zigbee-herdsman-converters hobeian.ts
- P3237 (2026-11-02): deprecated (ids kept) device_plug_energy_monitor and sensor_lcdtemphumidsensor_temphumidsensor — no couple of their own; every sourced couple attributed to them (data/mfs_db.json sacredCouples) is owned by another driver compose. Pattern: Athom `deprecated` driver flag (apps.developer.homey.app). Test p3237.
- P3238 (2026-11-02): CI gate scripts/ci/driver-signature-dup-gate.js — new driver with identical class+capabilities rejected unless a registered continuation or publish-hold driver; 225 existing drivers baselined. Test p3238.
- P3239 (2026-11-02): contact_sensor_2 held continuation — lumi.sensor_magnet / lumi.sensor_magnet.aq2 (6 spellings), whose only sourced couple among contact_sensor pids is TS0203 (data/mfs_db.json + sourced-couple corpus), moved with short pids TS0203/TY0203/DS01 (-228 combos). Test p3239.
- hogseto (GH#581): humidity 10x too low (4.27 % vs 42.7 %) on drivers bypassing the x10 quirk — P3245 shared ZclHumidityScale.
- P3243 (2026-11-02): CI learnings of 02/11 — full Node 22 suite incl. test/critical in pre-push + CI (tools/ci/mocha-flaky-retry.js: stale .homeybuild/build cleaned, --expose-gc, one isolated retry for the P2914/P3065 heap-flake allowlist, also in node-test-strict); scripts/ci/manifest-budget.js (app.json bytes, drivers, never-published, combos, P3227 parasite count; ratchet budget config/ci/manifest-budget.json) in ci-self-check + publish workflows; publish-hold-bisect records the Athom manifest-size-limit hypothesis (any never-published driver refused alone) + manifest trend + bounded learning ledger (P3097); scripts/ci/chain-route-new-couples.js in safe-auto-commit routes new mfrs of a full root to firstNonFull (P3206/P3223). Patterns: GitHub Actions docs, Mocha retries idea (mochajs), Athom app store limits question forum 161681. Test p3243.
- P3246 (2026-11-02): diy_custom_zigbee generic fallback — 18 coordinator/gateway productIds (ConBee/RaspBee/SLZB/ZigStar/ZZH/CC2531/Hue bridge…) with no sourced couple removed (coordinators never join Homey as end devices); generic DIY ids and all 306 mfrs kept, universal_zigbee untouched (generic TS ids). -5508 combos. Test p3246.
- finnamu (GH#516): _TZ3000_isw9u95y / TS0201 dropped by publish compaction — P3248 pinned; all 2026 reported couples now in survival gate.

- P3256/P3258 (03/11/2026): publish gate adopts a code/build-identical tip and primes CI on the tip when superseded (port from master).
## CI gate adopts a code-identical tip (P3256, 2026-11-03)
- Own work, no external code. Root cause found while unblocking master publishing: bot `[skip ci]` commits that touch `.js` left no code-identical CI run and kept moving the tip, so the P3036 gate held every upload as "CI superseded". The gate now counts the tip's CI when the tip has the same code as the gated SHA.

- P3258 (03/11/2026): publish gate counts only shipped build inputs when adopting a bot-moved tip, and primes CI on the tip when it holds as superseded.
- P3262 (03/11/2026): observed driver-count ceiling on Athom uploads (every accepted master build has exactly the last-accepted 347 drivers, every 348+ refused AggregateError; unconfirmed by Athom, ticket 157057): rule docs/rules/DRIVER_COUNT_CEILING.md, SSOT, CI gate scripts/ci/driver-count-ceiling-gate.js (warn master, fail stable-v5/bastien-home), requested by dlnraja.

## P3374 — other Homey Tuya app threads (2026-11-22)

- Andi and reporters on [Tuya Local](https://community.homey.app/t/154077) (current-position DP vs target DP; packed heat-pump setpoints; ceiling-fan quirks; diffuser DP mis-guess).
- SoPhos / SunBeech / ernesto_pons_montoro / Robert_Korus on [MOES](https://community.homey.app/t/156967) (ZC-LP01 `_TZ3210_5rta89nj`+TS0601; scene-remote double single-press; ZM-102-M garage already in `garage_door_opener`).
- late4marshmellow [Flow Converter](https://community.homey.app/t/154906) (`app.l4m.flowconverter`, [source](https://github.com/late4marshmellow/app.l4m.flowconverter); also thanks Martijn Poppen as credited there). Optional third-party app, never a dependency.
- Joyce_THart GreenBlue GB740 request in [162420](https://community.homey.app/t/162420) and ZHA issue 5709 (`_TZ3250_int1a7ht`+TS020C).
- Athom [Permissions](https://apps.developer.homey.app/the-basics/app/permissions): device apps must not request `homey:manager:api` (Tools apps only; store review can refuse it).

## P3384 — coded forum leads (2026-11-22)

- Calvin, smarthomesven, RonnyW, Roelof_Nuberg and Regina_van_der_Laan on [Tuya Cloud](https://community.homey.app/t/21313) (temperature shown x10; thermostat ambient-only; missing onoff listener).
- SunBeech and SergeP on [MOES](https://community.homey.app/t/156967) (scene-remote double single-press about 1 s after restart).
- Andi and reporters on [Tuya Local](https://community.homey.app/t/154077): Martin/MrMagu packed heat-pump DP 118 field 5; Stephen_Petitt feeder must not dispense on app restart; Mikko_Vayrynen Nedis WIFIPO120FWT switch DP in cmd 18; Welshsmarthome diffuser timer bound as mode; Simon_Salvin Mantra fan courtesy light and direction-while-off.
- Zigbee2MQTT / zigbee-herdsman-converters `src/devices/moes.ts` for Moes ZHT-S01 (`_TZE284_rlytpmij`+TS0601; DP 111/117 /10, DP 1 heat/off). Facts only, own implementation.
- P3401 (2026-11-23) Zigbee2MQTT / zigbee-herdsman-converters `src/devices/tuya.ts` @9bb230d, model ZS-300TF (Excellux, TS0601 `_TZE284_hdml1aav` / `_TZE2841000000_hdml1aav`): DP5 temperature /10, DP102 illuminance, DP111 water warning, DP112 fertility, DP103-116 settings; TS020C PIR: DP1 occupancy (0 = presence), DP4 battery, `manuSpecificTuya2` attribute 57345 illuminance. Facts only, own implementation. Reported by Tore_Grotte and TFD_Home (forum 140352 #2277-#2279).
- P3405 KB daily 2026-11-24 (facts only, own wording): warm thanks to Koen Kanters and the zigbee-herdsman-converters / Zigbee2MQTT contributors, the zigpy ZHA quirk authors, dresden elektronik (deCONZ DDF), Jason Rumney (tuya-local), the Domoticz-Zigbee team for z4d-certified-devices, Mariano Colmenarejo and the SmartThings Edge authors, Krassimir Kossev (Hubitat), the ioBroker.zigbee and Tasmota contributors and Johan Bendz: today's DP-name catalogue refresh and coverage matrix stand on your work.
- P3439 (2026-11-29) diag b75b10d2 (HOBEIAN ZG-204ZK, 9.0.1646) and GH#632 rocosol (TRV602Z battery 0 % + Developer Tools dump that shows Homey keeps the product id in `zb_product_id`, never `zb_model_id`). Facts only, own implementation.
- P3438 (2026-11-29) forum 140352 #2275-#2286: TFD_Home for the TS020C report (`_TZ3250_n8vj4qkh`+TS020C) and nquzaima / ilonaaaaaaa on ZHA quirks issue 5709 for showing the Tuya magic packet makes it report; Arve_Vang1 for FrankEver diag 56949320 (read-only status refresh). Facts only, own implementation.
- P3445 weekly upstream 2026-11-30 (facts only, own wording and own code): thanks to Koen Kanters and the zigbee-herdsman-converters contributors (Nous E6 #13923, Moes ZSS-QY-HP #13914, Ayvolt blinds #13904, AVATTO ZWSM16 #13855, Nova Digital ZTS-1B, ME201WZ, Beok TGM50-ZB, Novato ZPV-01 / Z2M #33817, and the ZT08 signed temperature fix b0a32b0/16cc40a reported in Z2M #33850 and zhc #13971); exact couples placed next to their upstream siblings where the manifest budget allows (ZT08 long id; TGM50-ZB long id on stable-v5).
- P3465 (2026-12-01) daily resume: zigpy/zha-device-handlers contributors (tuya_motion.py TuyaZG-204ZL, Apache-2.0) for the fact that DP105 is the lux report interval in minutes on `_TZE200_3towulqd`, and forum 140352 #761/#828 reporters for the frozen-lux symptom. Facts only, own implementation.
- P3468 (2026-12-01) forum 140352 #2298: TFD_Home for reporting that the TS020C shows motion but no temperature; zigpy/zha-device-handlers issue #5709 (ilonaaaaaaa, nquzaima) for the TS020C endpoint signature listing 0x0402/0x0405 next to the IAS zone and for the observation that those clusters stay silent on their units, and Zigbee2MQTT discussion #28386 for the dummy 0 readings. Temperature/humidity are now taken from 0x0402/0x0405 only when a plausible value really arrives (`_TZ3250_n8vj4qkh`/`_TZ3250_int1a7ht`+TS020C). Facts only, own implementation.
- P3470 (2026-12-01) forum 140352 #2294/#2297: Robert_Kujda for the sit-still and sofa tests that showed the HOBEIAN ZG-204ZK dropping presence after about a minute while the saved Presence Keep Time never reached the sensor; Zigbee2MQTT hobeian.ts ZG-204ZK and Z2M issues #31610/#31641 (pedropombeiro and others) for the DP2/DP4/DP102/DP123 settings, zigpy/zha-device-handlers issue #4837 (Classical-Gas) and PR #5123 (gilsonmandalogo, test note by PeterB-arch that this sleepy sensor may need its settings set again), and the deCONZ HOBEIAN ZG-204ZK DDF. Settings saved while the sensor sleeps are now kept and re-sent on wake instead of being overwritten by the old reported value. Facts only, own implementation.
- P3471 (2026-12-02) Tervix 119710 room thermostat (`_TZE284_xr5yfele`+TS0601): thanks to Koen Kanters and the zigbee-herdsman-converters contributors for the tuya.ts model 119710 definition (DP16 room temperature /10, DP50 heating setpoint /10, DP1 heat/off, DP39 child lock); reimplemented as an exact-couple core map on wall_thermostat, no code copied.

- P3480 (2026-12-05) forum 140352 #2298: TFD_Home for the second TS020C unit that stayed on "motion" with a warning triangle; nquzaima (zigpy/zha-device-handlers #5709) for the observation that _TZ3250_n8vj4qkh sends nothing until the Tuya magic packet and that its 0x0400/0x0402/0x0405 clusters are dummies, and Mouath Ibrahim for the Zigbee2MQTT TS020C definition (zigbee-herdsman-converters #9934/#9994: IAS occupancy, DP1/DP4, hold time 10/30/60/120 s). The handshake is retried on a bounded slow schedule, a motion state left on is cleared on every TS020C, a stale unreachable flag is cleared by a real frame and IAS is enrolled on wake when the node reports it is not. Facts only, own implementation.
- P3491 (2026-12-05) forum 140352 #2299: DomLAJO for the HOBEIAN ZG-204Z interview (IAS zone + occupancy + power configuration, no illuminance); Koenkk and the zigbee-herdsman-converters contributors (hobeian.ts ZG-204Z: IAS alarm_1, battery from genPowerCfg, no tuyaBase; Zigbee2MQTT issue #30676 robertboettcher8089 for the 125 s occupancy timeout fix), Smanar and MarkRotNF (deconz-rest-plugin issue #8266, ZG-204Z IAS-only DDF with battery 0x0021) for the cluster map.
- P3524 (2026-12-06) ZG-205Z/A 5.8GHz/24GHz presence radar (TS0225 `_TZE200_2aaelwxk`, `_TZE200_crq3r3la`, HOBEIAN|CK-BL702-MWS-01(7016)): Koenkk and the zigbee-herdsman-converters contributors (hobeian.ts ZG-205Z/A DP map, Zigbee2MQTT #18612 chewth91 and #19803 patrick-foubert-56770 / pejotigrek / kkondyl for the illuminance x100 report fixed in 1a923cf), the zigpy / zha-device-handlers contributors (tuya_motion.py TS0225 quirk, #2551 Jeppedy and evgenln for the device signature), kkossev (Hubitat 4-in-1 driver thread 122283, iEnam for the ZG-205Z signature) and JohanBendz/com.tuya.zigbee #506 STD078 / #831 mikkelnl for the Homey interviews. Profile is UNCONFIRMED (no Homey diag yet): dedicated EF00 DP map, IAS and ZCL lux only as fallbacks. Facts only, own implementation.

- HOBEIAN ZG-302ZM two-channel switch: Marcos_Babalawo interview (https://community.homey.app/t/app-pro-universal-tuya-zigbee-device-app-test/140352/2402), Koenkk Zigbee2MQTT converters (https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/devices/hobeian.ts), wonjj6768 SmartThings Edge (https://github.com/wonjj6768/smartthings-zigbee-edge-drivers/blob/a02fefeaa8879664361db6e4925ebd758be88698/source/src/contracts/families/ef00/presence/switch.lua).
