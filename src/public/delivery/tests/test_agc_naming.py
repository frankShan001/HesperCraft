import unittest

from harmony_delivery.signing.naming import (
    DEFAULT_PROJECT_NAME, agc_app_name, agc_profile_name, stable_short_id, validate_prefix,
)


class AgcNamingTests(unittest.TestCase):
    def test_labels_use_same_stable_id_without_changing_input(self):
        name = "我的应用"
        short_id = stable_short_id("app-123")
        self.assertRegex(short_id, r"^[0-9a-f]{8}$")
        self.assertEqual(agc_app_name("app-123", name, "app"), f"HC-应用-{name}-{short_id}")
        self.assertEqual(agc_profile_name("app-123"), f"hc-{short_id}-debug")
        self.assertEqual(DEFAULT_PROJECT_NAME, "HesperCraft-个人工厂-调试")
        self.assertEqual(name, "我的应用")

    def test_long_name_and_controls_preserve_type_and_id(self):
        label = agc_app_name("stable", "名字\n\x00" + "长" * 100, "atomic_service")
        self.assertEqual(len(label), 60)
        self.assertTrue(label.startswith("HC-元服务-名字"))
        self.assertTrue(label.endswith("-" + stable_short_id("stable")))
        self.assertNotIn("\n", label)
        self.assertNotIn("\x00", label)

    def test_prefix_and_bad_inputs(self):
        self.assertEqual(validate_prefix("Team123"), "Team123")
        self.assertTrue(agc_profile_name("id", "Team123").startswith("team123-"))
        for value in ("A", "a" * 13, "汉字", "a-b", "a\n"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_prefix(value)
        for app_id in ("", " id", "id\n"):
            with self.subTest(app_id=app_id), self.assertRaises(ValueError):
                stable_short_id(app_id)
        with self.assertRaises(ValueError):
            agc_app_name("id", "\n", "app")
        with self.assertRaises(ValueError):
            agc_app_name("id", "name", "unknown")


if __name__ == "__main__":
    unittest.main()
