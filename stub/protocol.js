// Generated from stub/protocol.json.
(function(root) {
    const protocol = {
  "name": "esp-io-rpc",
  "version": {
    "major": 1,
    "minor": 9
  },
  "byteOrder": "little",
  "framing": "SLIP",
  "maxPacketLength": 1024,
  "maxRegisterDelayUs": 100000,
  "buildVersion": "0.9.7",
  "header": [
    [
      "magic",
      "u8",
      4
    ],
    [
      "length",
      "u32"
    ]
  ],
  "status": {
    "OK": 0,
    "UNSUPPORTED": 1,
    "BAD_LENGTH": 2,
    "BAD_ARGUMENT": 3,
    "TIMEOUT": 4,
    "IO_ERROR": 5
  },
  "operations": {
    "CONFIGURE": 1,
    "TRANSFER": 2,
    "RELEASE": 3,
    "INFO": 4,
    "I2C_DISCOVER": 5,
    "I2C_DISCOVER_GROUP": 6
  },
  "identityFlags": {
    "MAC_VALID": 1,
    "FLASH_ID_VALID": 2
  },
  "packets": {
    "sync": {
      "magic": "SYNC",
      "response": "identity",
      "fields": [],
      "offsets": {},
      "size": 8
    },
    "identity": {
      "magic": "IDEN",
      "fields": [
        [
          "protocol_major",
          "u16"
        ],
        [
          "protocol_minor",
          "u16"
        ],
        [
          "max_packet_length",
          "u32"
        ],
        [
          "capabilities",
          "u32"
        ],
        [
          "flags",
          "u32"
        ],
        [
          "flash_jedec_id",
          "u32"
        ],
        [
          "reset_reason",
          "u32"
        ],
        [
          "mac",
          "u8",
          6
        ],
        [
          "cpu_cores",
          "u8"
        ],
        [
          "transport",
          "u8"
        ],
        [
          "chip",
          "char",
          16
        ],
        [
          "cpu",
          "char",
          16
        ],
        [
          "build",
          "char",
          32
        ],
        [
          "idf",
          "char",
          16
        ]
      ],
      "offsets": {
        "protocol_major": 8,
        "protocol_minor": 10,
        "max_packet_length": 12,
        "capabilities": 16,
        "flags": 20,
        "flash_jedec_id": 24,
        "reset_reason": 28,
        "mac": 32,
        "cpu_cores": 38,
        "transport": 39,
        "chip": 40,
        "cpu": 56,
        "build": 72,
        "idf": 104
      },
      "size": 120
    },
    "error": {
      "magic": "ERRO",
      "fields": [
        [
          "request_magic",
          "char",
          4
        ],
        [
          "status",
          "u32"
        ]
      ],
      "offsets": {
        "request_magic": 8,
        "status": 12
      },
      "size": 16
    },
    "register_command": {
      "magic": "REGC",
      "response": "register_response",
      "fields": [
        [
          "operation",
          "u32"
        ],
        [
          "address",
          "u32"
        ],
        [
          "value",
          "u32"
        ],
        [
          "mask",
          "u32"
        ],
        [
          "delay_us",
          "u32"
        ]
      ],
      "offsets": {
        "operation": 8,
        "address": 12,
        "value": 16,
        "mask": 20,
        "delay_us": 24
      },
      "size": 28
    },
    "register_response": {
      "magic": "REGR",
      "fields": [
        [
          "status",
          "u32"
        ],
        [
          "value",
          "u32"
        ]
      ],
      "offsets": {
        "status": 8,
        "value": 12
      },
      "size": 16
    },
    "module_command": {
      "fields": [
        [
          "operation",
          "u16"
        ],
        [
          "port",
          "u16"
        ],
        [
          "timeout_us",
          "u32"
        ]
      ],
      "trailing": "Module-specific configuration or transfer bytes; reserved until implemented.",
      "offsets": {
        "operation": 8,
        "port": 10,
        "timeout_us": 12
      },
      "size": 16
    },
    "module_response": {
      "fields": [
        [
          "status",
          "u32"
        ],
        [
          "operation",
          "u16"
        ],
        [
          "port",
          "u16"
        ]
      ],
      "trailing": "Module-specific result bytes; empty for UNSUPPORTED.",
      "offsets": {
        "status": 8,
        "operation": 12,
        "port": 14
      },
      "size": 16
    },
    "sdmmc_command": {
      "magic": "SDMC",
      "response": "sdmmc_response",
      "fields": [
        [
          "operation",
          "u16"
        ],
        [
          "port",
          "u16"
        ],
        [
          "timeout_us",
          "u32"
        ],
        [
          "command",
          "u16"
        ],
        [
          "response_type",
          "u16"
        ],
        [
          "argument",
          "u32"
        ],
        [
          "data_bytes",
          "u16"
        ],
        [
          "application",
          "u16"
        ]
      ],
      "offsets": {
        "operation": 8,
        "port": 10,
        "timeout_us": 12,
        "command": 16,
        "response_type": 18,
        "argument": 20,
        "data_bytes": 24,
        "application": 26
      },
      "size": 28
    },
    "sdmmc_response": {
      "magic": "SDMR",
      "fields": [
        [
          "status",
          "u32"
        ],
        [
          "operation",
          "u16"
        ],
        [
          "port",
          "u16"
        ],
        [
          "command",
          "u16"
        ],
        [
          "response_type",
          "u16"
        ],
        [
          "argument",
          "u32"
        ],
        [
          "sd_error",
          "u32"
        ],
        [
          "events",
          "u32"
        ],
        [
          "data_events",
          "u32"
        ],
        [
          "transferred",
          "u32"
        ],
        [
          "descriptor",
          "u32"
        ],
        [
          "dma_status",
          "u32"
        ],
        [
          "response0",
          "u32"
        ],
        [
          "response1",
          "u32"
        ],
        [
          "response2",
          "u32"
        ],
        [
          "response3",
          "u32"
        ]
      ],
      "trailing": "Exactly 512 sector bytes only after a successful CMD17; otherwise empty.",
      "offsets": {
        "status": 8,
        "operation": 12,
        "port": 14,
        "command": 16,
        "response_type": 18,
        "argument": 20,
        "sd_error": 24,
        "events": 28,
        "data_events": 32,
        "transferred": 36,
        "descriptor": 40,
        "dma_status": 44,
        "response0": 48,
        "response1": 52,
        "response2": 56,
        "response3": 60
      },
      "size": 64
    },
    "peripheral_command": {
      "fields": [
        [
          "operation",
          "u16"
        ],
        [
          "port",
          "u16"
        ],
        [
          "timeout_us",
          "u32"
        ],
        [
          "args",
          "u32",
          8
        ]
      ],
      "trailing": "I2C TX bytes or one full-duplex SPI TX block, bounded by INFO limits.",
      "offsets": {
        "operation": 8,
        "port": 10,
        "timeout_us": 12,
        "args": 16
      },
      "size": 48
    },
    "peripheral_response": {
      "fields": [
        [
          "status",
          "u32"
        ],
        [
          "operation",
          "u16"
        ],
        [
          "port",
          "u16"
        ],
        [
          "error",
          "u32"
        ],
        [
          "actual_hz",
          "u32"
        ],
        [
          "values",
          "u32",
          8
        ]
      ],
      "trailing": "Successful I2C/SPI RX bytes; no bytes on failure. Tag matches module response.",
      "offsets": {
        "status": 8,
        "operation": 12,
        "port": 14,
        "error": 16,
        "actual_hz": 20,
        "values": 24
      },
      "size": 56
    },
    "capture_command": {
      "magic": "IOCC",
      "response": "capture_response",
      "fields": [
        [
          "operation",
          "u16"
        ],
        [
          "count",
          "u16"
        ],
        [
          "selection",
          "u32"
        ]
      ],
      "trailing": true,
      "offsets": {
        "operation": 8,
        "count": 10,
        "selection": 12
      },
      "size": 16
    },
    "capture_plan": {
      "magic": "IOCC",
      "response": "capture_response",
      "fields": [
        [
          "operation",
          "u16"
        ],
        [
          "slot",
          "u16"
        ],
        [
          "pin",
          "u16"
        ],
        [
          "flags",
          "u16"
        ],
        [
          "low_us",
          "u32"
        ],
        [
          "data_delay_us",
          "u32"
        ],
        [
          "steps",
          "u32",
          9
        ],
        [
          "wait_addr",
          "u32"
        ],
        [
          "wait_mask",
          "u32"
        ],
        [
          "data_addr",
          "u32"
        ],
        [
          "data_mask",
          "u32"
        ],
        [
          "invalid_mask",
          "u32"
        ],
        [
          "idle_addr",
          "u32"
        ],
        [
          "idle_mask",
          "u32"
        ],
        [
          "cleanup_addr",
          "u32"
        ],
        [
          "cleanup_mask",
          "u32"
        ]
      ],
      "offsets": {
        "operation": 8,
        "slot": 10,
        "pin": 12,
        "flags": 14,
        "low_us": 16,
        "data_delay_us": 20,
        "steps": 24,
        "wait_addr": 60,
        "wait_mask": 64,
        "data_addr": 68,
        "data_mask": 72,
        "invalid_mask": 76,
        "idle_addr": 80,
        "idle_mask": 84,
        "cleanup_addr": 88,
        "cleanup_mask": 92
      },
      "size": 96
    },
    "capture_response": {
      "magic": "IOCR",
      "fields": [
        [
          "status",
          "u32"
        ],
        [
          "count",
          "u16"
        ],
        [
          "failed_slot",
          "u16"
        ],
        [
          "duration_us",
          "u32"
        ],
        [
          "detail",
          "u32"
        ]
      ],
      "trailing": true,
      "offsets": {
        "status": 8,
        "count": 12,
        "failed_slot": 14,
        "duration_us": 16,
        "detail": 20
      },
      "size": 24
    },
    "adc_setup": {
      "magic": "IOCC",
      "response": "capture_response",
      "fields": [
        [
          "operation",
          "u16"
        ],
        [
          "init_count",
          "u16"
        ],
        [
          "analog_count",
          "u16"
        ],
        [
          "unit_count",
          "u16"
        ],
        [
          "bus_control",
          "u32"
        ],
        [
          "bus_select",
          "u32"
        ],
        [
          "bus_select_mask",
          "u32"
        ],
        [
          "bus_command_mask",
          "u32"
        ],
        [
          "block",
          "u32"
        ],
        [
          "major",
          "u32",
          3
        ],
        [
          "minor",
          "u32",
          3
        ],
        [
          "version_min",
          "u32"
        ],
        [
          "version_exact",
          "u32"
        ],
        [
          "minor_multiplier",
          "u32"
        ],
        [
          "units",
          "u32",
          38
        ]
      ],
      "trailing": true,
      "offsets": {
        "operation": 8,
        "init_count": 10,
        "analog_count": 12,
        "unit_count": 14,
        "bus_control": 16,
        "bus_select": 20,
        "bus_select_mask": 24,
        "bus_command_mask": 28,
        "block": 32,
        "major": 36,
        "minor": 48,
        "version_min": 60,
        "version_exact": 64,
        "minor_multiplier": 68,
        "units": 72
      },
      "size": 224
    },
    "fuse_record": {
      "fields": [
        [
          "record_length",
          "u16"
        ],
        [
          "name_length",
          "u8"
        ],
        [
          "data_type",
          "u8"
        ],
        [
          "bit_count",
          "u16"
        ],
        [
          "data_length",
          "u16"
        ]
      ],
      "embedded": true,
      "offsets": {
        "record_length": 0,
        "name_length": 2,
        "data_type": 3,
        "bit_count": 4,
        "data_length": 6
      },
      "size": 8
    },
    "step_command": {
      "magic": "STPC",
      "response": "step_response",
      "fields": [
        [
          "pin",
          "u16"
        ],
        [
          "slot",
          "u16"
        ],
        [
          "min_delay_ns",
          "u32"
        ],
        [
          "max_delay_us",
          "u32"
        ],
        [
          "settle_us",
          "u32"
        ],
        [
          "repetitions",
          "u16"
        ],
        [
          "mode_mask",
          "u16"
        ],
        [
          "mux_addr",
          "u32"
        ],
        [
          "pull_up",
          "u32"
        ],
        [
          "pull_down",
          "u32"
        ],
        [
          "output_addr",
          "u32"
        ],
        [
          "enable_addr",
          "u32"
        ],
        [
          "enable_set_addr",
          "u32"
        ],
        [
          "enable_clear_addr",
          "u32"
        ],
        [
          "set_addr",
          "u32"
        ],
        [
          "clear_addr",
          "u32"
        ],
        [
          "input_addr",
          "u32"
        ],
        [
          "bit_mask",
          "u32"
        ]
      ],
      "offsets": {
        "pin": 8,
        "slot": 10,
        "min_delay_ns": 12,
        "max_delay_us": 16,
        "settle_us": 20,
        "repetitions": 24,
        "mode_mask": 26,
        "mux_addr": 28,
        "pull_up": 32,
        "pull_down": 36,
        "output_addr": 40,
        "enable_addr": 44,
        "enable_set_addr": 48,
        "enable_clear_addr": 52,
        "set_addr": 56,
        "clear_addr": 60,
        "input_addr": 64,
        "bit_mask": 68
      },
      "size": 72
    },
    "step_response": {
      "magic": "STPR",
      "fields": [
        [
          "status",
          "u32"
        ],
        [
          "pin",
          "u16"
        ],
        [
          "point_count",
          "u16"
        ],
        [
          "mode_mask",
          "u32"
        ],
        [
          "min_delay_ns",
          "u32"
        ],
        [
          "max_delay_us",
          "u32"
        ],
        [
          "settle_us",
          "u32"
        ],
        [
          "repetitions",
          "u16"
        ],
        [
          "measurement",
          "u16"
        ],
        [
          "duration_us",
          "u32"
        ],
        [
          "sample_count",
          "u16"
        ],
        [
          "first_adc_trigger_ns",
          "u16"
        ]
      ],
      "trailing": "sample_count packed records: mean_q4 uint16 and actual_delay_ns uint32. Order: falling then rising, mode ascending, delay ascending. mean_q4 is raw ADC or digital 0/1 multiplied by 16. first_adc_trigger_ns uses the former reserved uint16: mean edge-to-ADC-trigger time at the first point, 0=unavailable, 65535=saturated. It does not establish the analog sample aperture.",
      "offsets": {
        "status": 8,
        "pin": 12,
        "point_count": 14,
        "mode_mask": 16,
        "min_delay_ns": 20,
        "max_delay_us": 24,
        "settle_us": 28,
        "repetitions": 32,
        "measurement": 34,
        "duration_us": 36,
        "sample_count": 40,
        "first_adc_trigger_ns": 42
      },
      "size": 44
    }
  },
  "registerOperations": {
    "READ": 0,
    "WRITE": 1
  },
  "sdmmcResponseTypes": {
    "NONE": 0,
    "R1": 1,
    "R1B": 2,
    "R2": 3,
    "R3": 4,
    "R6": 5,
    "R7": 6
  },
  "sdmmcErrors": {
    "NONE": 0,
    "RESPONSE_TIMEOUT": 1,
    "COMMAND_TIMEOUT": 2,
    "RESPONSE_CRC": 3,
    "DATA_CRC": 4,
    "DATA_TIMEOUT": 5,
    "SHORT_DATA": 6,
    "CARD_STATUS": 7,
    "BUSY_TIMEOUT": 8,
    "DMA": 9,
    "HOST": 10,
    "NOT_CONFIGURED": 11
  },
  "capabilities": {
    "REGISTERS": 0,
    "I2C": 1,
    "SPI": 2,
    "SDMMC": 3,
    "RMT": 4,
    "PWM": 5,
    "UART": 6,
    "I2S": 7,
    "CAPTURE": 8,
    "FLASH": 9,
    "FUSES": 10,
    "I2C_DISCOVER": 11,
    "I2C_DISCOVER_GROUP": 12
  },
  "modules": {
    "I2C": {
      "command": "I2CC",
      "response": "I2CR"
    },
    "SPI": {
      "command": "SPIC",
      "response": "SPIR"
    },
    "SDMMC": {
      "command": "SDMC",
      "response": "SDMR"
    },
    "RMT": {
      "command": "RMTC",
      "response": "RMTR"
    },
    "PWM": {
      "command": "PWMC",
      "response": "PWMR"
    },
    "UART": {
      "command": "UARC",
      "response": "UARR"
    },
    "I2S": {
      "command": "I2SC",
      "response": "I2SR"
    },
    "FLASH": {
      "command": "FLAC",
      "response": "FLAR"
    },
    "FUSES": {
      "command": "FUSC",
      "response": "FUSR"
    }
  },
  "peripheralErrors": {
    "NONE": 0,
    "NACK": 1,
    "TIMEOUT": 2,
    "ARBITRATION": 3,
    "SHORT_DATA": 4,
    "NOT_CONFIGURED": 5,
    "TIMER_CONFLICT": 6,
    "BUS": 7,
    "BAD_PORT": 8,
    "BAD_CLOCK": 9,
    "BAD_SPEED": 10,
    "BAD_TRANSFER": 11,
    "BAD_TIMEOUT": 12,
    "BUSY": 13,
    "BAD_SEQUENCE": 14,
    "UNDERRUN": 15
  },
  "captureOperations": {
    "GPIO_CONFIGURE": 1,
    "ADC_CONFIGURE": 2,
    "GPIO_SCAN": 3,
    "ADC_SCAN": 4,
    "RELEASE": 5,
    "ADC_INITIALIZE": 6,
    "ADC_RELEASE": 7
  },
  "captureResult": {
    "size": 12,
    "offsets": {
      "pin": 0,
      "kind": 2,
      "value": 4,
      "offset_us": 8
    },
    "kinds": {
      "GPIO_BANK": 0,
      "ADC": 1,
      "CALIBRATION": 2
    },
    "maxBanks": 4,
    "maxChannels": 24
  },
  "rmtOperations": {
    "BEGIN": 16,
    "APPEND": 17,
    "SEND": 18,
    "ABORT": 19
  },
  "rmtEncodings": {
    "RAW": 0,
    "BITMAP": 1
  },
  "flashOperations": {
    "INFO": 4,
    "READ": 16,
    "WRITE": 17,
    "ERASE": 18,
    "CHECK": 19,
    "VERIFY": 20,
    "PROBE_STEP": 21
  },
  "flashErrors": {
    "NONE": 0,
    "NO_DEVICE": 1,
    "RANGE": 2,
    "ALIGNMENT": 3,
    "ROM": 4,
    "NEEDS_ERASE": 5,
    "VERIFY": 6,
    "UNSUPPORTED_MODE": 7,
    "PROBE_ORDER": 8,
    "ROM_CONTEXT": 9
  },
  "fuseOperations": {
    "INFO": 4,
    "READ": 16
  },
  "fuseTypes": {
    "UNSIGNED": 1,
    "HEX": 2,
    "BOOLEAN": 3,
    "BIT_COUNT": 4,
    "ODD_PARITY": 5,
    "MAC": 6,
    "BYTES": 7,
    "TEXT": 8,
    "OPTIONAL_ID": 9
  },
  "stepResponse": {
    "maxPoints": 16,
    "maxRecords": 160,
    "recordSize": 6,
    "defaultMaxDelayUs": 10000,
    "defaultSettleUs": 10000,
    "defaultRepetitions": 4,
    "maxRepetitions": 16,
    "maxDurationUs": 8000000,
    "referenceVolts": 3.3,
    "modes": {
      "PULL": 0,
      "D0": 1,
      "D1": 2,
      "D2": 3,
      "D3": 4
    }
  }
};
    if (typeof module === "object" && module.exports) module.exports = protocol;
    else (root.ESPIO ||= {}).rpcProtocol = protocol;
})(globalThis);
