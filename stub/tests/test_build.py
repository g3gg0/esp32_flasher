import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_wire import ROOT

sys.path.insert(0, str(ROOT / 'scripts'))
from build import include_dirs
from targets import load_targets, validate_layout, check_manifests


class BuildTest(unittest.TestCase):
    def test_includes_target_specific_esp_rom_caps_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            components = Path(temp) / 'components'
            (components / 'esp_rom/esp32').mkdir(parents=True)

            self.assertIn(components / 'esp_rom/esp32', include_dirs(components, 'esp32', Path(temp) / 'out'))

    def test_all_manifests_match_layout_and_protocol(self):
        check_manifests()

    def test_download_windows_and_aliases(self):
        configs = load_targets()
        for name, cfg in configs.items():
            for change in ({'text': '0x42000000'}, {'data': '0x50000000'},
                           {'stack': 4097}, {'dataBudget': 0x100000},
                           {'dmaUncachedOffset': '0x1000'}):
                with self.subTest(name=name, change=change), self.assertRaises(ValueError):
                    validate_layout(name, {**cfg, **change})
        for name, address in [('esp32c2', '0x3fca4000'), ('esp32c61', '0x40804000'),
                              ('esp32s2', '0x3ffb8000'), ('esp32s3', '0x3fc88000')]:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'Overlapping'):
                validate_layout(name, {**configs[name], 'data': address})

    def test_c3_rejects_overlapping_physical_ram_reservations(self):
        config = load_targets()['esp32c3']
        with tempfile.TemporaryDirectory() as temp, patch('targets.ROOT', Path(temp)):
            target = Path(temp) / 'esp32c3' / 'target.json'
            target.parent.mkdir()
            target.write_text(json.dumps({**config, 'data': '0x3fc84000'}))

            with self.assertRaisesRegex(ValueError, 'Overlapping code/data reservations'):
                load_targets()


if __name__ == '__main__':
    unittest.main()
