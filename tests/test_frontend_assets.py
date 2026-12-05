import unittest

from fastapi.testclient import TestClient

from backend.core.schemas import ProviderConfig
from backend.main import create_app


class FrontendAssetsTests(unittest.TestCase):
    def test_stable_asset_urls_revalidate_on_repeat_visits(self):
        with TestClient(create_app(ProviderConfig(), history_path=None)) as client:
            for path in ("/js/main.js", "/js/api.js", "/js/ui_account.js", "/styles/home.css"):
                with self.subTest(path=path):
                    first = client.get(path)
                    self.assertEqual(first.status_code, 200)
                    self.assertEqual(first.headers["Cache-Control"], "no-cache")
                    repeat = client.get(path, headers={"If-None-Match": first.headers["ETag"]})
                    self.assertEqual(repeat.status_code, 304)
                    self.assertEqual(repeat.headers["Cache-Control"], "no-cache")
