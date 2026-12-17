import json
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

import app
from app import YEKATERINBURG, is_drive_url, lesson_time, parse_schedule, successful_copy_is_fresh, validate_schedule_date


class FakeResponse:
    def __init__(self, body=b"", status=200, headers=None, url="https://drive.google.com/uc"):
        self.body = body
        self.status_code = status
        self.headers = headers or {}
        self.url = url
        self.closed = False

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def iter_content(self, chunk_size=65536):
        for offset in range(0, len(self.body), chunk_size):
            yield self.body[offset:offset + chunk_size]

    def close(self):
        self.closed = True


class SecurityBoundaryTests(unittest.TestCase):
    def test_streamed_download_rejects_declared_oversized_content(self):
        response = FakeResponse(headers={"Content-Length": "100"})
        with mock.patch.object(app, "MAX_PDF_BYTES", 10):
            with self.assertRaisesRegex(RuntimeError, "превышает"):
                app._read_response_limited(response, app.MAX_PDF_BYTES)

    def test_streamed_download_rejects_oversized_chunked_content(self):
        response = FakeResponse(body=b"x" * 11)
        with self.assertRaisesRegex(RuntimeError, "превышает"):
            app._read_response_limited(response, 10)

    def test_drive_redirect_to_untrusted_host_is_rejected(self):
        redirect = FakeResponse(status=302, headers={
            "Location": "https://attacker.example/payload"
        })
        with mock.patch.object(app.SESSION, "get", return_value=redirect):
            with self.assertRaisesRegex(RuntimeError, "недоверенный"):
                app._drive_get("https://drive.google.com/uc")
        self.assertTrue(redirect.closed)

    def test_pdf_download_is_streamed_and_signature_checked(self):
        response = FakeResponse(
            body=b"%PDF-1.7\ncontent",
            headers={"Content-Type": "application/pdf", "Content-Length": "15"}
        )
        with mock.patch.object(app, "_drive_get", return_value=response):
            result = app.download_pdf("https://drive.google.com/file/d/example/view")
        self.assertEqual(result, b"%PDF-1.7\ncontent")
        self.assertTrue(response.closed)

    def test_drive_url_requires_exact_https_host(self):
        self.assertTrue(is_drive_url("https://drive.google.com/file/d/abc/view"))
        self.assertFalse(is_drive_url("http://drive.google.com/file/d/abc/view"))
        self.assertFalse(is_drive_url("https://drive.google.com.attacker.example/file/d/abc/view"))
        self.assertFalse(is_drive_url("https://attacker.example/drive.google.com/file/d/abc/view"))
        self.assertFalse(is_drive_url("https://user@drive.google.com/file/d/abc/view"))
        self.assertFalse(is_drive_url("https://drive.google.com:8443/file/d/abc/view"))
        self.assertFalse(is_drive_url("https://drive.google.com:invalid/file/d/abc/view"))

    def test_pdf_parser_rejects_non_pdf_and_oversized_input(self):
        with self.assertRaisesRegex(RuntimeError, "сигнатуру PDF"):
            parse_schedule(b"not a pdf")
        with mock.patch.object(app, "MAX_PDF_BYTES", 3):
            with self.assertRaisesRegex(RuntimeError, "превышает лимит"):
                parse_schedule(b"%PDF-test")


class ScheduleDateValidationTests(unittest.TestCase):
    def test_date_and_weekday_mismatch_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "не совпадают"):
            validate_schedule_date(date(2026, 12, 1), "Среда", date(2026, 11, 30))

    def test_past_pdf_date_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "прошедшая дата"):
            validate_schedule_date(date(2026, 11, 30), "Понедельник", date(2026, 12, 1))

    def test_valid_date_derives_weekday_when_missing(self):
        self.assertEqual(validate_schedule_date(date(2026, 12, 2), None, date(2026, 12, 1)), "Среда")

    def test_current_and_future_dates_are_accepted(self):
        today = date(2026, 12, 1)
        self.assertEqual(validate_schedule_date(today, "Вторник", today), "Вторник")
        self.assertEqual(validate_schedule_date(date(2026, 12, 2), "Среда", today), "Среда")


class BellScheduleTests(unittest.TestCase):
    def test_monday_tuesday_thursday_times(self):
        expected = ("09:35", "10:15")
        for day in (date(2026, 11, 30), date(2026, 12, 1), date(2026, 12, 3)):
            with self.subTest(day=day):
                self.assertEqual(lesson_time(day, 2), expected)

    def test_wednesday_and_friday_times(self):
        expected = ("08:50", "09:30")
        for day in (date(2026, 12, 2), date(2026, 12, 4)):
            with self.subTest(day=day):
                self.assertEqual(lesson_time(day, 2), expected)

    def test_zero_lesson_is_not_scheduled_wednesday_or_friday(self):
        self.assertEqual(lesson_time(date(2026, 12, 2), 0), (None, None))
        self.assertEqual(lesson_time(date(2026, 12, 4), 0), (None, None))

    def test_lesson_eight(self):
        self.assertEqual(lesson_time(date(2026, 12, 1), 8), ("14:40", "15:20"))
        self.assertEqual(lesson_time(date(2026, 12, 2), 8), ("13:55", "14:35"))

    def test_lesson_nine_through_twelve_match_the_official_bell_schedule(self):
        self.assertEqual(lesson_time(date(2026, 12, 1), 9), ("15:25", "16:05"))
        self.assertEqual(lesson_time(date(2026, 12, 1), 12), ("17:40", "18:20"))
        self.assertEqual(lesson_time(date(2026, 12, 2), 9), ("14:45", "15:25"))
        self.assertEqual(lesson_time(date(2026, 12, 2), 12), ("17:00", "17:40"))

    def test_unknown_lesson_has_no_bell_time(self):
        self.assertEqual(lesson_time(date(2026, 12, 1), 13), (None, None))

    def test_weekends_have_no_bell_times(self):
        self.assertEqual(lesson_time(date(2026, 12, 5), 1), (None, None))
        self.assertEqual(lesson_time(date(2026, 12, 6), 1), (None, None))

    def test_weekday_name_can_be_used_without_date(self):
        self.assertEqual(lesson_time("Вторник", 2), ("09:35", "10:15"))

    def test_successful_copy_expiry_covers_one_school_year(self):
        now = datetime(2026, 12, 1, 12, tzinfo=YEKATERINBURG)
        fresh = {"status": "ok", "updatedAt": (now - timedelta(days=369)).isoformat(), "days": [{}]}
        expired = {"status": "ok", "updatedAt": (now - timedelta(days=371)).isoformat(), "days": [{}]}
        self.assertTrue(successful_copy_is_fresh(fresh, now))
        self.assertFalse(successful_copy_is_fresh(expired, now))

    def test_future_timestamp_is_not_accepted_as_fresh(self):
        now = datetime(2026, 12, 1, 12, tzinfo=YEKATERINBURG)
        future = {"status": "ok", "updatedAt": (now + timedelta(days=1)).isoformat(), "days": [{}]}
        self.assertFalse(successful_copy_is_fresh(future, now))


class FallbackStateTests(unittest.TestCase):
    def test_failed_refresh_publishes_fresh_previous_copy_as_stale(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "schedule.json"
            old = {
                "class": "9Г", "updatedAt": datetime.now(YEKATERINBURG).isoformat(),
                "days": [{"date": "2026-12-01", "lessons": [{"number": 1, "subject": "Физ"}]}],
                "status": "ok", "warnings": []
            }
            output.write_text(json.dumps(old), encoding="utf-8")
            with mock.patch.object(app, "OUT", output), mock.patch.object(
                app, "fetch_pdf", side_effect=RuntimeError("network down")
            ):
                app.main()
            result = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(result["status"], "stale")
            self.assertEqual(result["days"], old["days"])
            self.assertIsNotNone(result["lastAttemptAt"])

    def test_undated_refresh_is_rejected_and_previous_copy_is_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "schedule.json"
            old = {
                "class": "9Г", "updatedAt": datetime.now(YEKATERINBURG).isoformat(),
                "days": [{"date": "2026-12-01", "lessons": [{"number": 1, "subject": "Физ"}]}],
                "status": "ok", "warnings": []
            }
            output.write_text(json.dumps(old), encoding="utf-8")
            undated = [{
                "date": None, "weekday": "Вторник", "isSchoolDay": True,
                "warnings": ["В PDF не указана дата расписания."],
                "lessons": [{"number": 1, "subject": "Физ"}]
            }]
            with mock.patch.object(app, "OUT", output), mock.patch.object(
                app, "fetch_pdf", return_value=b"%PDF"
            ), mock.patch.object(app, "parse_schedule", return_value=undated):
                app.main()
            result = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(result["status"], "stale")
            self.assertEqual(result["days"], old["days"])
            self.assertIsNotNone(result["lastAttemptAt"])

    def test_expired_previous_copy_becomes_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "schedule.json"
            old = {
                "class": "9Г",
                "updatedAt": (datetime.now(YEKATERINBURG) - timedelta(days=371)).isoformat(),
                "days": [{"date": "2026-11-23", "lessons": [{"number": 1, "subject": "Физ"}]}],
                "status": "ok"
            }
            output.write_text(json.dumps(old), encoding="utf-8")
            with mock.patch.object(app, "OUT", output), mock.patch.object(
                app, "fetch_pdf", side_effect=RuntimeError("network down")
            ):
                app.main()
            result = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["days"], [])

    def test_write_failure_is_not_retried_as_fallback_write(self):
        with mock.patch.object(app, "fetch_pdf", return_value=b"%PDF"), mock.patch.object(
            app, "parse_schedule", return_value=[{
                "date": "2026-12-03", "weekday": "Четверг", "isSchoolDay": True,
                "warnings": [], "lessons": [{"number": 1, "subject": "Физ"}]
            }]
        ), mock.patch.object(app, "write_json", side_effect=OSError("disk full")) as writer:
            with self.assertRaises(OSError):
                app.main()
            self.assertEqual(writer.call_count, 1)


class AtomicWriteTests(unittest.TestCase):
    def test_replace_failure_preserves_previous_json_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "schedule.json"
            previous = '{"status":"ok","days":[]}'
            output.write_text(previous, encoding="utf-8")
            with mock.patch.object(app, "OUT", output), mock.patch.object(
                Path, "replace", side_effect=OSError("disk full")
            ):
                with self.assertRaisesRegex(OSError, "disk full"):
                    app.write_json({"status": "ok", "days": [{"date": "2026-12-01"}]})
            self.assertEqual(output.read_text(encoding="utf-8"), previous)


if __name__ == "__main__":
    unittest.main()
