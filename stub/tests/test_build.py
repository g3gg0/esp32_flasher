import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_wire import ROOT

sys.path.insert(0, str(ROOT / 'scripts'))
from build import include_dirs
from targets import load_targets


class BuildTest(unittest.TestCase):
    def test_includes_target_specific_esp_rom_caps_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            components = Path(temp) / 'components'
            (components / 'esp_rom/esp32').mkdir(parents=True)

            self.assertIn(components / 'esp_rom/esp32', include_dirs(components, 'esp32', Path(temp) / 'out'))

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
