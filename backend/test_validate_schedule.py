"""Regression tests for the published timetable validator."""
import unittest
from datetime import datetime, timezone

from validate_schedule import validate_payload


def valid_payload():
    return {
        "class": "9Г",
        "status": "ok",
        "updatedAt": "2026-12-14T00:39:22+05:00",
        "days": [{
            "date": "2026-12-14",
            "weekday": "Понедельник",
            "isSchoolDay": True,
            "warnings": [],
            "lessons": [
                {"number": 0, "start": "08:00", "end": "08:30", "subject": "РОВ", "room": "302"},
                {"number": 1, "start": "08:40", "end": "09:20", "subject": "Иняз", "room": "309"},
            ],
        }],
    }


class ValidatePayloadTests(unittest.TestCase):
    def test_accepts_valid_payload_and_zero_lesson_number(self):
        result = validate_payload(
            valid_payload(), now=datetime(2026, 12, 14, tzinfo=timezone.utc)
        )
        self.assertEqual(result["days"], 1)
        self.assertEqual(result["lessons"], 2)

    def test_rejects_non_ok_status(self):
        payload = valid_payload()
        payload["status"] = "stale"
        with self.assertRaisesRegex(ValueError, "status='ok'"):
            validate_payload(payload)

    def test_rejects_duplicate_dates(self):
        payload = valid_payload()
        payload["days"].append(dict(payload["days"][0]))
        with self.assertRaisesRegex(ValueError, "повторяющаяся дата"):
            validate_payload(payload)

    def test_rejects_noncanonical_iso_date(self):
        payload = valid_payload()
        payload["days"][0]["date"] = "20261214"
        with self.assertRaisesRegex(ValueError, "expected YYYY-MM-DD format"):
            validate_payload(payload)

    def test_rejects_weekday_date_mismatch(self):
        payload = valid_payload()
        payload["days"][0]["weekday"] = "Вторник"
        with self.assertRaisesRegex(ValueError, "не совпадают"):
            validate_payload(payload)

    def test_rejects_duplicate_lesson_numbers(self):
        payload = valid_payload()
        payload["days"][0]["lessons"].append(dict(payload["days"][0]["lessons"][0]))
        with self.assertRaisesRegex(ValueError, "повторяется номер урока"):
            validate_payload(payload)

    def test_rejects_invalid_lesson_number(self):
        payload = valid_payload()
        payload["days"][0]["lessons"][0]["number"] = 13
        with self.assertRaisesRegex(ValueError, "от 0 до 12"):
            validate_payload(payload)

    def test_rejects_invalid_time_range(self):
        payload = valid_payload()
        payload["days"][0]["lessons"][0]["end"] = "07:59"
        with self.assertRaisesRegex(ValueError, "позже начала"):
            validate_payload(payload)

    def test_rejects_missing_subject(self):
        payload = valid_payload()
        payload["days"][0]["lessons"][0]["subject"] = " "
        with self.assertRaisesRegex(ValueError, "предмет не указан"):
            validate_payload(payload)

    def test_accepts_lesson_notes(self):
        payload = valid_payload()
        payload["days"][0]["lessons"][0]["notes"] = ["Для мальчиков"]
        result = validate_payload(
            payload, now=datetime(2026, 12, 14, tzinfo=timezone.utc)
        )
        self.assertEqual(result["lessons"], 2)

    def test_rejects_invalid_lesson_notes(self):
        payload = valid_payload()
        payload["days"][0]["lessons"][0]["notes"] = [" ", 3]
        with self.assertRaisesRegex(ValueError, r"\.notes"):
            validate_payload(payload)

    def test_rejects_empty_school_day(self):
        payload = valid_payload()
        payload["days"][0]["lessons"] = []
        with self.assertRaisesRegex(ValueError, "не содержит уроков"):
            validate_payload(payload)

    def test_rejects_stale_payload_when_age_limit_is_requested(self):
        with self.assertRaisesRegex(ValueError, "устарело"):
            validate_payload(
                valid_payload(),
                now=datetime(2026, 12, 20, tzinfo=timezone.utc),
                max_age_days=5,
            )

    def test_rejects_naive_timestamp(self):
        payload = valid_payload()
        payload["updatedAt"] = "2026-12-14T00:39:22"
        with self.assertRaisesRegex(ValueError, "часовой пояс"):
            validate_payload(payload)


if __name__ == "__main__":
    unittest.main()
