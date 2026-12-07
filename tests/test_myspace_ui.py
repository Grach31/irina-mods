import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "miniapp"

class MySpaceReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.html = (APP / "index.html").read_text(encoding="utf-8")

    def test_editorial_covers_are_bundled_webp(self):
        for name in ("moda", "finds", "oura", "fashion", "history"):
            with self.subTest(name=name):
                path = APP / "assets" / "editorial" / f"{name}.webp"
                image = path.read_bytes()
                self.assertEqual(image[8:12], b"WEBP")
                self.assertGreater(len(image), 5000)
                self.assertIn(f"assets/editorial/{name}.webp", self.html)

    def test_all_five_sections_present(self):
        for id_ in ("openModa", "openFinds", "openOura", "openFashion", "openHistory"):
            self.assertIn(f'id="{id_}"', self.html)
        for id_ in ("settingsSpace", "historySpace"):
            self.assertIn(f'id="{id_}"', self.html)

    def test_editorial_sections_refresh_when_opened(self):
        self.assertIn("if(space==='fashion')loadFashion(true);", self.html)
        self.assertIn("loadMySpaceEditorial(space,true);", self.html)
        self.assertIn("async function loadFashion(force=false)", self.html)

    def test_saved_owner_session_is_restored(self):
        self.assertIn("client.auth.getSession()", self.html)
        self.assertIn("await activatePasswordSession(session)", self.html)

    def test_login_gate_does_not_flash_during_session_restore(self):
        self.assertIn('id="pwaBoot"', self.html)
        self.assertIn('class="pwa-gate hidden" id="pwaGate" style="display:none"', self.html)
        self.assertIn("restored=await activatePasswordSession(session);", self.html)
        self.assertIn("$('pwaBoot').classList.add('hidden');", self.html)
        self.assertIn("if(!restored)showPwaGate(true);", self.html)

    def test_obsolete_login_options_removed(self):
        self.assertIn("signInWithPassword", self.html)
        self.assertIn("myspace.auth.v1", self.html)
        self.assertNotIn("registerPasskey", self.html)
        self.assertNotIn("signInWithPasskey", self.html)
        self.assertNotIn("experimental:{passkey:true}", self.html)
        self.assertNotIn('id="passkeyEnroll"', self.html)
        self.assertNotIn('id="pwaPairBtn"', self.html)
        self.assertNotIn('id="loginKeyBtn"', self.html)
        self.assertNotIn('id="independentEnroll"', self.html)
        self.assertNotIn("Face ID", self.html)

    def test_settings_and_gestures_present(self):
        self.assertIn("myspace.theme.v1", self.html)
        self.assertIn("prefers-color-scheme: dark", self.html)
        self.assertIn("msGoBack()", self.html)
        self.assertIn("msRefreshCurrent()", self.html)
        self.assertIn('id="pullIndicator"', self.html)
        self.assertNotIn("TELEGRAM + SAFARI", self.html)

    def test_moda_preserves_older_publication_history(self):
        """Keep decided legacy materials independently of their age."""
        builder = (ROOT / "scripts" / "build_miniapp_catalog.py").read_text(encoding="utf-8")
        self.assertNotIn("did.startswith(today", builder)
        self.assertNotIn("meta.get('status') != 'published' and", builder)
        for name in ("2026-11-13-allweneed-evening-edit",
                     "2026-11-13-mix-contrast-details",
                     "2026-11-14-mix-knit-and-satin"):
            self.assertTrue((ROOT / "drafts" / (name + ".json")).is_file(), name)

    def test_retired_public_drafts_removed_from_source(self):
        # Only non-final public drafts selected by the release inventory.
        for name in (
            "2026-11-13-myspace-panel-test",
            "2026-11-15-mix-knit-midi-and-bag",
            "2026-11-15-sela-knit-and-scarf",
            "2026-11-16-love-republic-grey-knit",
            "2026-11-16-mix-cream-wool",
            "2026-11-19-idol-grey-knit",
            "2026-11-19-mix-chocolate-textures",
            "2026-11-20-mix-friday-denim-and-knit",
            "2026-11-21-mix-caramel-knit-and-denim",
            "2026-11-23-extra-velvet-brown-02",
            "2026-11-23-mix-angora-satin-city",
            "2026-11-24-mix-milky-knit-tailoring",
            "2026-11-25-mix-burgundy-midi-dublin",
        ):
            self.assertFalse((ROOT / "drafts" / (name + ".json")).exists(), name)

    def test_fashion_daily_has_no_publisher_allowlist(self):
        """Publisher domains must not silently hide editorial news."""
        data = json.loads((APP / "fashion-daily.json").read_text(encoding="utf-8"))
        self.assertTrue(data["items"])
        start = self.html.index("const fashionSafeUrl=value=>{")
        end = self.html.index("const fashionArt=", start)
        validator = self.html[start:end]
        self.assertIn("u.protocol==='https:'", validator)
        self.assertNotIn("vogue\\.com", validator)
        self.assertNotIn("posta-magazine\\.ru", validator)
        self.assertNotIn("elle\\.com", validator)
        self.assertNotIn("test(u.hostname)", validator)

    def test_moda_has_only_one_hub_navigation_button(self):
        self.assertIn('id="modaBack"', self.html)
        self.assertNotIn("const hubBtn=document.createElement('button')", self.html)
        self.assertIn('id="galleryPrev"', self.html)
        self.assertIn('id="galleryNext"', self.html)
        self.assertIn('id="galleryDots"', self.html)
        self.assertIn("setupGalleryControls(galleryImages.length,slide)", self.html)

    def test_shared_gesture_controller_is_deployed(self):
        self.assertIn('src="gestures.js?', self.html)
        self.assertTrue((APP / 'gestures.js').is_file())

    def test_private_drafts_and_read_only_public_history(self):
        self.assertIn("return ['published','rejected'].includes(d.meta.status);", self.html)
        self.assertIn("d.privatePreview===true&&", self.html)
        self.assertIn("['Редактировать','edit','secondary']", self.html)
        self.assertIn("['Отклонить','reject','secondary']", self.html)
        self.assertIn("['Опубликовать в Telegram','publish','']", self.html)
        self.assertNotIn("async function act(action,d)", self.html)
        self.assertIn('id="navPublished"', self.html)

    def test_editorial_category_filters_removed(self):
        for token in ('id="filters"', 'id="modaCategories"', 'id="findsFilters"',
                      'id="fashionFilters"', 'data-notice-filter=', 'data-finds-category=',
                      'data-moda-category=', 'data-filter='):
            self.assertNotIn(token, self.html)
        for token in ('id="findsSearch"', 'id="findsSaved"', 'id="noticesReadAll"',
                      'id="sleepRange"', 'id="activityMeasure"'):
            self.assertIn(token, self.html)

    def test_retired_sections_are_not_rendered_or_loaded(self):
        for token in ('id="openReels"', 'id="openTrends"', 'id="reelsSpace"',
                      'id="trendsSpace"', 'renderTrendRadar', 'reels-studio.json',
                      'trend-radar.json', 'data-hub-finds'):
            self.assertNotIn(token, self.html)
        self.assertIn("msRetiredSpaces.has(requestedSpace)?'hub'", self.html)
        self.assertIn("if(msRetiredSpaces.has(space))", self.html)
        css = (APP / "myspace-editorial.css").read_text(encoding="utf-8")
        self.assertIn("repeat(5, minmax(min-content, 1fr))", css)

    def test_historical_photo_renderer_present(self):
        self.assertIn("msHistoryFigure(", self.html)

if __name__ == "__main__":
    unittest.main()
