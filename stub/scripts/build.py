#!/usr/bin/env python3
"""Small freestanding RAM stub, built against the exported ESP-IDF 6.1 SDK."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from targets import WINDOWS, load_targets, generate as generate_targets

ROOT = Path(__file__).resolve().parents[1]


def run(args):
    subprocess.run([str(a) for a in args], check=True)


def include_dirs(components, target, out):
    includes = [out, ROOT / "include", components / "esp_common/include", components / "esp_rom/include", components / f"esp_rom/{target}", components / f"esp_rom/{target}/include", components / f"soc/{target}/include", components / f"soc/{target}/register", components / f"soc/{target}/register/hw_ver1", components / "soc/include", components / "esp_hw_support/include", components / "esp_hal/include"]
    includes += [components / f'hal/{target}/include', components / 'hal/include', components / 'hal/platform_port/include', components / f'esp_rom/{target}/include/{target}']
    for name in ('clock', 'regi2c', 'i2c', 'gpspi', 'ledc', 'gpio', 'rmt'):
        includes += [components / f'esp_hal_{name}/{target}/include', components / f'esp_hal_{name}/include']
    includes += [p / 'include' for p in components.iterdir() if p.name != 'linux' and (p / 'include').is_dir()]
    return includes


def build(target):
    idf = Path(os.environ.get("IDF_PATH", ""))
    version_file = idf / "tools/cmake/version.cmake"
    if not version_file.is_file() or "IDF_VERSION_MAJOR 6" not in version_file.read_text() or "IDF_VERSION_MINOR 1" not in version_file.read_text():
        raise SystemExit("Source ESP-IDF 6.1 export.sh before building.")
    configs = load_targets()
    if target not in configs:
        raise SystemExit(f"Unknown stub target: {target}")
    cfg = configs[target]
    generate_targets()
    spec = json.loads((ROOT / "protocol.json").read_text())
    prefix = cfg["compiler"]
    if not shutil.which(prefix + "gcc"):
        raise SystemExit(f"Missing {prefix}gcc; source ESP-IDF export.sh")
    if cfg['cpu'] == 'xtensa':
        multilib = subprocess.check_output([prefix + 'gcc', '--print-multi-directory'], text=True).strip()
        if multilib.split('/')[0] != target:
            raise SystemExit(f'{target}: compiler selected {multilib}, expected target-specific IDF wrapper')
    out = ROOT / "build" / target
    out.mkdir(parents=True, exist_ok=True)
    run([sys.executable, ROOT / "scripts/generate-protocol.py"])
    run([sys.executable, ROOT / "scripts/generate-fuses.py", "--idf", idf])
    (out / "sdkconfig.h").write_text(f'#pragma once\n#define CONFIG_IDF_TARGET_{target.upper()} 1\n#define CONFIG_IDF_TARGET "{target}"\n#define CONFIG_ESP_ROM_HAS_LD_STUB 1\n#define CONFIG_ESP32P4_SELECTS_REV_LESS_V3 1\n#define CONFIG_FREERTOS_UNICORE 1\n#define CONFIG_LOG_DEFAULT_LEVEL 0\n')
    components = idf / "components"
    includes = include_dirs(components, target, out)
    text, data = int(cfg["text"], 0), int(cfg["data"], 0)
    text_budget, data_budget, stack = cfg["textBudget"], cfg["dataBudget"], cfg["stack"]
    linker = f'''ENTRY(_start)
MEMORY {{ iram (rx) : ORIGIN = {text:#x}, LENGTH = {text_budget}
         dram (rw) : ORIGIN = {data:#x}, LENGTH = {data_budget} }}
SECTIONS {{
  .text : ALIGN(16) {{ KEEP(*(.entry)) *(.literal .literal.*) *(.text .text.* .iram1 .iram1.*) }} > iram
  .data : ALIGN(16) {{ *(.rodata .rodata.* .srodata .srodata.*) *(.data .data.* .sdata .sdata.*) }} > dram
  __global_pointer$ = ADDR(.data) + 0x800;
  .bss (NOLOAD) : ALIGN(16) {{ _bss_start = .; *(.bss .bss.* .sbss .sbss.*) *(COMMON) . = ALIGN(16); _bss_end = .; }} > dram
  .dma (NOLOAD) : ALIGN(64) {{ *(.dma .dma.*) . = ALIGN(64); }} > dram
  .stack (NOLOAD) : ALIGN(16) {{ . += {stack}; _stack_top = .; }} > dram
  /DISCARD/ : {{ *(.eh_frame .eh_frame.* .comment .riscv.attributes .xtensa.info) }}
}}
ASSERT(SIZEOF(.text) <= {text_budget}, "IRAM budget exceeded")
ASSERT(_stack_top <= ORIGIN(dram) + LENGTH(dram), "DRAM budget exceeded")
'''
    (out / "stub.ld").write_text(linker)
    flags = ["-Os", "-flto", "-Wl,-u,memset,-u,memcpy", "-g", "-Wall", "-Wextra", "-Werror", "-ffreestanding", "-fno-builtin", "-fno-stack-protector", "-ffunction-sections", "-fdata-sections", "-nostdlib", "-Wl,--gc-sections", f"-Wl,-Map={out / 'stub.map'}", f"-T{out / 'stub.ld'}", f'-DSTUB_CHIP="{target}"', f'-DSTUB_CPU="{cfg["cpu"]}"', f'-DSTUB_CORES={cfg["cores"]}', f'-DSTUB_IDF="6.1"', f'-DSTUB_UART_HEADER="{target}/rom/uart.h"', f'-DSTUB_REG_START={cfg["registerStart"]}u', f'-DSTUB_REG_END={cfg["registerEnd"]}u', f'-DSTUB_HAS_SDMMC={int(cfg.get("sdmmc", False))}', f'-DSTUB_DMA_UNCACHED_OFFSET={cfg.get("dmaUncachedOffset", "0x0")}u']
    # The LEDC HAL changed during IDF 6.1 development.
    if "sig_out0_idx" in (components / "esp_hal_ledc/include/hal/ledc_periph.h").read_text():
        flags.append("-DSTUB_LEGACY_LEDC=1")
    if cfg["cpu"] == "riscv32":
        flags += ["-march=rv32imc_zicsr_zifencei", "-mabi=ilp32", "-msmall-data-limit=0", "-mno-relax"]
    else:
        # IDF's xtensa-esp32[s2/s3]-elf wrappers select the correct CPU plugin
        # and matching libgcc multilib automatically.
        flags += ["-mlongcalls", "-mtext-section-literals"]
    flags += ['-DNDEBUG', '-DSTUB_HAS_PERIPHERALS=1', '-DSTUB_HAS_FLASH=1', '-DSTUB_HAS_FUSES=1', f'-DSTUB_HAS_RMT={int(target not in ("esp32c2", "esp32c61"))}']
    for inc in includes:
        if inc.is_dir():
            flags += ["-isystem" if inc.is_relative_to(components) else "-I", str(inc)]
    rom = components / f"esp_rom/{target}/ld"
    for name in (f"{target}.rom.ld", f"{target}.rom.api.ld"):
        flags += [f"-T{rom / name}"]
    flags += [f'-T{components / f"soc/{target}/ld/{target}.peripherals.ld"}']
    legacy_flash = rom / f'{target}.rom.spiflash_legacy.ld'
    if legacy_flash.is_file():
        flags += [f'-T{legacy_flash}']
    elf = out / "stub.elf"
    sources = [ROOT / f'src/{name}' for name in ('start.S', 'stub.c', 'platform.c', 'gpio_pad.c', 'sdmmc.c', 'capture.c', 'adc_calibration.c', 'rmt.c', 'rmt_port.c', 'flash.c', 'flash_port.c', 'fuses.c', 'peripheral.c', 'peripheral_port.c')]
    # Verify the download-mode windows against the actual target SDK headers.
    (ilo, ihi), (dlo, dhi), alias = WINDOWS[target]
    checks = out / 'ram_checks.c'
    checks.write_text(f"""#include "soc/soc.h"
_Static_assert({ilo:#x} >= SOC_IRAM_LOW && {ihi:#x} <= SOC_IRAM_HIGH, "invalid IRAM");
_Static_assert({dlo:#x} >= SOC_DRAM_LOW && {dhi:#x} <= SOC_DRAM_HIGH, "invalid DRAM");
#ifdef SOC_DIRAM_INVERTED
_Static_assert({ihi:#x} <= SOC_DIRAM_IRAM_LOW && {dhi:#x} <= SOC_DIRAM_DRAM_LOW, "inverted SRAM");
#else
_Static_assert({ilo:#x} >= SOC_DIRAM_IRAM_LOW && {ihi:#x} <= SOC_DIRAM_IRAM_HIGH, "invalid shared IRAM");
_Static_assert({alias or 0:#x} == SOC_DIRAM_IRAM_LOW - SOC_DIRAM_DRAM_LOW, "invalid SRAM alias");
#endif
#ifdef SOC_DIRAM_ROM_RESERVE_HIGH
_Static_assert({ilo:#x} >= SOC_DIRAM_ROM_RESERVE_HIGH && {dlo:#x} >= SOC_DIRAM_ROM_RESERVE_HIGH, "ROM RAM");
#endif
""")
    sources.append(checks)
    if target == 'esp32':
        sources += [components / 'soc/esp32/dport_access.c']
        # IDF replaces the original ESP32 ROM flash routines (including an
        # unsafe status-register unlock). Keep those fixes in this RAM stub.
        patch = out / 'flash-rom.o'
        run([prefix + 'gcc', *flags, '-Wno-unused-parameter', '-Wno-sign-compare', '-c', components / 'esp_rom/patches/esp_rom_spiflash.c', '-o', patch])
        sources += [patch]
    sources += [components / f'esp_hal_{name}/{target}/{stem}_periph.c' for name, stem in [('i2c', 'i2c'), ('gpspi', 'spi'), ('ledc', 'ledc')]]
    if target not in ('esp32c2','esp32c61'):
        sources += [components / f'esp_hal_rmt/{target}/rmt_periph.c']
    run([prefix + "gcc", *flags, *sources, "-o", elf, "-lgcc"])
    from elftools.elf.elffile import ELFFile
    with elf.open("rb") as stream:
        image = ELFFile(stream)
        for section in image.iter_sections():
            if section["sh_flags"] & 2 and section["sh_size"] and section.name not in (".text", ".data", ".bss", ".dma", ".stack"):
                raise SystemExit(f"Unexpected allocated section {section.name}; refusing RAM manifest")
        for name, origin in ((".text", text), (".data", data)):
            if image.get_section_by_name(name)["sh_addr"] != origin:
                raise SystemExit(f"{target}: {name} is not linked at its upload address")
        stack_section = image.get_section_by_name(".stack")
        if stack_section["sh_size"] != stack or stack_section["sh_addr"] % 16:
            raise SystemExit(f"{target}: invalid stack")
    # Only these two sections are loadable. BSS/stack are reserved, not uploaded.
    segments = []
    for section, address in ((".text", text), (".data", data)):
        dest = out / (section[1:] + ".bin")
        run([prefix + "objcopy", "-O", "binary", "-j", section, elf, dest])
        payload = dest.read_bytes()
        # ROM MEM_DATA stores whole words on some targets (e.g. S3 IRAM); an unaligned tail hangs the ROM.
        payload += bytes(-len(payload) % 4)
        if payload:
            segments.append({"address": address, "data": base64.b64encode(payload).decode(), "length": len(payload), "sha256": hashlib.sha256(payload).hexdigest()})
    symbols = subprocess.check_output([prefix + "nm", "-n", str(elf)], text=True)
    symbol_values = {line.split()[2]: int(line.split()[0], 16) for line in symbols.splitlines() if len(line.split()) == 3}
    used = symbol_values["_stack_top"] - data
    if (len(segments) != 2 or segments[0]["length"] > text_budget or
            not segments[1]["length"] + stack <= used <= data_budget or
            used + data != stack_section["sh_addr"] + stack or
            not text <= symbol_values["_start"] < text + segments[0]["length"]):
        raise SystemExit(f"{target}: invalid padded upload or run-time footprint")
    manifest = {"format": "esp-io-ram-stub-v1", "chip": target, "protocolMajor": spec["version"]["major"], "entry": symbol_values["_start"], "ramOnly": True, "requiresRom": True, "buildVersion": spec["buildVersion"], "idfVersion": "6.1", "ram": {"textStart": text, "textBudget": text_budget, "dataStart": data, "dataBudget": data_budget, "stackBytes": stack, "dataUsed": symbol_values["_stack_top"] - data}, "segments": segments}
    (ROOT / target / "stub.json").write_text(json.dumps(manifest, indent=2) + "\n")
    run([prefix + "size", elf])
    print(f'{target}: upload {sum(s["length"] for s in segments)} bytes, DRAM incl. stack {manifest["ram"]["dataUsed"]} bytes')


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", required=True)
    args = parser.parse_args()
    build(args.target)
