# Flow + L99 audit — 2026-12-31

Failing steps: **0** / 8

| Step | OK |
|------|----|
| flow-dups | yes |
| flows-integrity | yes |
| flow-coherence | yes |
| flow-fleet-enrich | yes |
| appjson-flow-dedupe | yes |
| voice-safety | yes |
| dp-cluster-flow-coverage | yes |
| button-flow-harvest | yes |

## Notes

- Runtime heuristics: `lib/flow/FlowCardHeuristics.js` (no invented `*_1gang_button_pressed`).
- Physical pattern: `{driver}_physical_gang{N}_{on|off}`.
- Memory: do not preload all flow compose into Homey heap — this audit is CI-only.

### flow-dups

```
Flow card ID uniqueness OK (6231 compose ids)

```

### flows-integrity

```
--- Starting Flows Integrity Audit ---
--- Summary ---
Missing Flows: 0
Format Errors: 0

```

### flow-coherence

```
on_wireless_2 : button_wireless_2_button_2gang_button_scene_recall → orphan tokens: scene_id
  - button_wireless_3 : button_wireless_3_button_3gang_button_scene_recall → orphan tokens: scene_id
  - button_wireless_4 : button_wireless_4_button_4gang_button_scene_recall → orphan tokens: scene_id
  - button_wireless_4 : button_wireless_4_fut089z_on → orphan tokens: zone
  - button_wireless_4 : button_wireless_4_fut089z_off → orphan tokens: zone
  - button_wireless_4 : button_wireless_4_fut089z_brightness → orphan tokens: zone, brightness
  - button_wireless_4 : button_wireless_4_fut089z_color_temperature → orphan tokens: zone, mireds, warmth
  - button_wireless_4 : button_wireless_4_fut089z_color → orphan tokens: zone, hue, saturation
  - button_wireless_4 : button_wireless_4_fut089z_scene → orphan tokens: zone, scene
  - button_wireless_smart : button_wireless_smart_button_1_scene_recall → orphan tokens: scene_id
  - button_wireless_smart : button_wireless_smart_button_2_scene_recall → orphan tokens: scene_id
  - button_wireless_smart : button_wireless_smart_button_3_scene_recall → orphan tokens: scene_id
  - button_wireless_smart : button_wireless_smart_button_4_scene_recall → orphan tokens: scene_id
  - button_wireless_usb : button_wireless_usb_button_1gang_button_scen_1252c → orphan tokens: scene_id
  - ir_blaster : ir_blaster_learning_started → orphan tokens: protocol, frequency, duration
  - ir_blaster : ir_blaster_learning_state_changed → orphan tokens: state, state_code

```

### flow-fleet-enrich

```
sence_radar_aoyan_ay204t_motion_alarm",
        "presence_radar_aoyan_ay204t_illuminance_changed"
      ],
      "actions": []
    },
    {
      "driver": "presence_sensor_radar_zg205za",
      "orphans": 1,
      "triggers": [],
      "actions": []
    },
    {
      "driver": "remote_button_wireless_wall",
      "orphans": 5,
      "triggers": [],
      "actions": []
    },
    {
      "driver": "sauna_thermostat_ae5503",
      "orphans": 0,
      "triggers": [
        "sauna_thermostat_ae5503_target_temperature_changed"
      ],
      "actions": [
        "sauna_thermostat_ae5503_enable_child_lock",
        "sauna_thermostat_ae5503_disable_child_lock"
      ]
    },
    {
      "driver": "smart_knob",
      "orphans": 1,
      "triggers": [],
      "actions": []
    },
    {
      "driver": "smart_knob_zg101zd",
      "orphans": 4,
      "triggers": [],
      "actions": []
    },
    {
      "driver": "switch_wall_6gang_metering",
      "orphans": 0,
      "triggers": [
        "switch_wall_6gang_metering_measure_power_changed",
        "switch_wall_6gang_metering_voltage_changed",
        "switch_wall_6gang_metering_current_changed"
      ],
      "actions": []
    },
    {
      "driver": "thermostat_vrf_bvrf_l001",
      "orphans": 0,
      "triggers": [
        "thermostat_vrf_bvrf_l001_target_temperature_changed"
      ],
      "actions": [
        "thermostat_vrf_bvrf_l001_enable_child_lock",
        "thermostat_vrf_bvrf_l001_disable_child_lock"
      ]
    }
  ]
}

```

### appjson-flow-dedupe

```
{
  "mode": "dry-run",
  "removed": {
    "triggers": 0,
    "conditions": 0,
    "actions": 0
  },
  "kept": {
    "triggers": 74,
    "conditions": 54,
    "actions": 109
  },
  "homeycompose": {
    "removed": {
      "triggers": 0,
      "conditions": 0,
      "actions": 0
    },
    "files": []
  }
}

```

### voice-safety

```
Google Assistant voice-safety gate
Drivers checked: 479
button.* capabilities checked: 634
OK: button.* event-only (getable/setable false); class:button|remote may use device-view.

```

### dp-cluster-flow-coverage

```
_TYZB01_aneiicmq|TS0003
  - _TZ3210_zxbtub8r|TS110E
  - _TZ3000_18ejxno0|TS0012
  - _TZ3000_qewo8dlz|TS0013
  - _TYZB01_iuepbmpv|TS0121
  - _TZ3000_saiqcn0y|TS0201
  - _TZ3000_xr3htd96|TS0201
  - _TZ3000_j0ktmul1|TS011F
  - _TYZB01_bagt1e4o|TS0014
  - _TZ3000_e98krvvk|TS0012
  - _TYZB01_b8cr31hp|TS0003
  - _TYZB01_xiuox57i|TS0013
  - _TZ3000_5e5ptb24|TS0013
  - _TZ3000_aezbqpcu|TS0013
  - _TZ3000_hlwm8e96|TS0013
  - _TZ3000_lrgccsxm|TS0013
  - _TZ3000_thhxrept|TS0003
  - _TZ3000_wyhuocal|TS0013
  - _TZ3000_r0pmi2p3|TS0014
  - _TYZB01_vzrytttn|TS0012
  - _TZ3000_s8r1qoyq|TS0012
  - _TZ3000_dku2cfsc|TS0044
  - _TZ3210_cehuw1lw|TS011F
  - _TZ3210_a2erlvb8|TS0002
  - _TZ3210_a2erlvb8|TS000F
  - _TZ3000_bgtzm4ny|TS0044
  - _TZE200_aj0oxo1i|TS0225
  - _TZ3000_6oabgtzv|TS0207
  - _TZ3000_fdxihpp7|TS0001
  - _TZ3000_kjfzuycl|TS004F
  - _TYZB01_qezuin6k|TS110F
  - _TZE200_wrmhp6b3|TS0601
  - _TZE600_ogyg1y6b|TS0105
  - _TZE600_5cu64znk|TS0105
  - _TZE200_fl8cuafl|TS0601
  - _TZ3000_tzvbimpq|TS0042
  - _TZE204_nqqylykc|TS0601
  - _TZE200_crq3r3la|TS0601
  - _TZ3000_w8jwkczz|TS0043
  - _TZE284_vuwtqx0t|TS0601
  - _TZ3000_2dlwlvex|TS0003
  - _TZ3000_nrfkrgf4|TS0046
  - _TZ3000_pd9mpyh4|TS0044
  - _TZE204_ltwbm23f|TS0601

## Flow heuristic smoke
```json
{
  "undeclaredReturnsNull": true,
  "remoteResolves": true,
  "sceneResolves": true,
  "capabilityResolves": true
}
```

## Commands
```bash
node tools/ci/sync-dp-couple-knowledge.js --apply
npm run audit:dp-couples
npm run flow:l99
```


```

### button-flow-harvest

```
Drivers": 53,
  "appLevelButtonTriggers": [
    "button_pressed",
    "button_double_press",
    "button_long_press",
    "button_triple_clicked",
    "button_multi_press",
    "button_release",
    "button_matrix",
    "virtual_button_pressed",
    "remote_button_pressed",
    "knob_rotated"
  ],
  "appLevelButtonTriggersMissing": [],
  "topByTriggers": [
    {
      "driverId": "scene_switch_4",
      "triggers": 51
    },
    {
      "driverId": "button_wireless_8",
      "triggers": 46
    },
    {
      "driverId": "scene_switch_6ch",
      "triggers": 41
    },
    {
      "driverId": "button_wireless_6",
      "triggers": 36
    },
    {
      "driverId": "button_wireless_4",
      "triggers": 35
    },
    {
      "driverId": "scene_switch_6",
      "triggers": 35
    },
    {
      "driverId": "wall_remote_6_gang",
      "triggers": 35
    },
    {
      "driverId": "button_wireless_smart",
      "triggers": 30
    },
    {
      "driverId": "button_wireless_4_ts0041",
      "triggers": 26
    },
    {
      "driverId": "remote_button_wireless_handheld",
      "triggers": 26
    },
    {
      "driverId": "handheld_remote_4_buttons",
      "triggers": 25
    },
    {
      "driverId": "wall_remote_4_gang",
      "triggers": 25
    },
    {
      "driverId": "button_wireless_3",
      "triggers": 22
    },
    {
      "driverId": "remote_button_emergency_sos",
      "triggers": 21
    },
    {
      "driverId": "wall_remote_4_gang_3",
      "triggers": 21
    }
  ]
}

```
