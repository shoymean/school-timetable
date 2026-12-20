import unittest
from datetime import datetime
from unittest import mock

import app

PAGE_TEXT = "РАСПИСАНИЕ на 3 декабря 2026 уч.г. Четверг\n9А 9Б 9В 9Г 10А 10Б 11А 11Б"


def w(x0, y0, text):
    return (x0, y0, x0 + 6 * len(text), y0 + 9, text, 0, 0, 0)


class FakeDocument(list):
    def __init__(self, pages):
        super().__init__(pages)
        self.closed = False

    def close(self):
        self.closed = True


class FakePage:
    class rect:
        height = 842.0

    def __init__(self, words, text=PAGE_TEXT):
        self._words, self._text = words, text

    def get_text(self, kind, sort=False):
        return self._words if kind == "words" else self._text


def parse(pages):
    # Freeze "today" so historical PDF fixtures remain valid over time.
    fixed_now = datetime(2026, 12, 1, tzinfo=app.YEKATERINBURG)
    with (
        mock.patch.object(app.fitz, "open", return_value=pages),
        mock.patch.object(app, "datetime", mock.Mock(now=mock.Mock(return_value=fixed_now))),
    ):
        return app.parse_schedule(b"%PDF")


HEADER = [w(70.1, 524.1, "9А"), w(253.3, 524.1, "9Г"), w(314.5, 524.1, "10А")]
NUMBERS = [w(41.8, y, str(n)) for n, y in
           ((0, 538.3), (1, 552.7), (2, 576.7), (3, 600.7), (4, 624.7), (5, 650.6))]


class ParseScheduleTests(unittest.TestCase):
    def test_basic_lessons_with_rooms(self):
        words = HEADER + NUMBERS + [
            w(253.3, 576.7, "Ф-ра"),
            w(253.3, 600.7, "Физ"), w(275.1, 600.7, "307"),
            w(314.5, 600.7, "Общ"),
            w(253.3, 624.7, "Кл.ч."), w(282.8, 624.7, "302"),
        ]
        result = parse([FakePage(words)])
        self.assertEqual(result[0]["date"], "2026-12-03")
        self.assertEqual(result[0]["weekday"], "Четверг")
        lessons = result[0]["lessons"]
        self.assertEqual([(l["number"], l["subject"], l["room"]) for l in lessons],
                         [(2, "Ф-ра", None), (3, "Физ", "307"), (4, "Кл.ч.", "302")])
        self.assertEqual((lessons[0]["start"], lessons[0]["end"]), ("09:35", "10:15"))
        self.assertTrue(result[0]["isSchoolDay"])

    def test_subgroups_in_one_cell_become_one_lesson(self):
        words = HEADER + NUMBERS + [
            w(253.3, 596.0, "Иняз"), w(278.0, 596.0, "310"),
            w(253.3, 606.0, "Иняз"), w(278.0, 606.0, "309"),
        ]
        lessons = parse([FakePage(words)])[0]["lessons"]
        self.assertEqual(len(lessons), 1)
        self.assertEqual(lessons[0]["number"], 3)
        self.assertEqual(lessons[0]["subject"], "Иняз")
        self.assertEqual(lessons[0]["room"], "310/309")

    def test_gender_annotation_is_attached_to_the_subject(self):
        words = HEADER + NUMBERS + [
            w(253.3, 600.7, "Физра"),
            w(253.3, 610.0, "мальч"),
        ]
        lessons = parse([FakePage(words)])[0]["lessons"]
        self.assertEqual(len(lessons), 1)
        self.assertEqual(lessons[0]["number"], 3)
        self.assertEqual(lessons[0]["subject"], "Физра")
        self.assertEqual(lessons[0]["notes"], ["Для мальчиков"])

    def test_girls_annotation_is_attached_to_the_subject(self):
        words = HEADER + NUMBERS + [
            w(253.3, 600.7, "Физра"),
            w(253.3, 610.0, "дев"),
        ]
        lessons = parse([FakePage(words)])[0]["lessons"]
        self.assertEqual(lessons[0]["subject"], "Физра")
        self.assertEqual(lessons[0]["notes"], ["Для девочек"])

    def test_short_gender_labels_are_stored_as_lesson_notes(self):
        for label, expected in (("м", "Для мальчиков"), ("д", "Для девочек")):
            with self.subTest(label=label):
                words = HEADER + NUMBERS + [
                    w(253.3, 600.7, "Труд"),
                    w(253.3, 610.0, label),
                ]
                lesson = parse([FakePage(words)])[0]["lessons"][0]
                self.assertEqual(lesson["subject"], "Труд")
                self.assertEqual(lesson["notes"], [expected])

    def test_stray_text_far_from_any_number_fails(self):
        words = HEADER + NUMBERS + [w(253.3, 576.7, "Ф-ра"), w(253.3, 800.0, "примечание")]
        with self.assertRaises(RuntimeError):
            parse([FakePage(words)])

    def test_weekday_mismatch_is_rejected(self):
        words = HEADER + NUMBERS + [w(253.3, 576.7, "Ф-ра")]
        page = FakePage(words, "РАСПИСАНИЕ на 3 декабря 2026 уч.г. Среда")
        with self.assertRaisesRegex(RuntimeError, "не совпадают"):
            parse([page])

    def test_missing_date_is_published_with_warning(self):
        words = HEADER + NUMBERS + [w(253.3, 576.7, "Ф-ра")]
        page = FakePage(words, "РАСПИСАНИЕ Вторник\n9А 9Б 9В 9Г")
        result = parse([page])
        self.assertIsNone(result[0]["date"])
        self.assertIn("В PDF не указана дата расписания.", result[0]["warnings"])
        self.assertEqual((result[0]["lessons"][0]["start"], result[0]["lessons"][0]["end"]), ("09:35", "10:15"))

    def test_multiple_class_pages_use_first_match(self):
        first = FakePage(HEADER + NUMBERS + [w(253.3, 576.7, "Ф-ра")])
        second = FakePage(HEADER + NUMBERS + [w(253.3, 576.7, "Физ")])
        result = parse([first, second])
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["lessons"][0]["subject"], "Ф-ра")

    def test_lesson_thirteen_is_published_without_a_bell_time(self):
        words = HEADER + NUMBERS + [w(41.8, 674.7, "13"), w(253.3, 674.7, "Проект")]
        result = parse([FakePage(words)])
        lesson = next(item for item in result[0]["lessons"] if item["number"] == 13)
        self.assertEqual((lesson["start"], lesson["end"]), (None, None))

    def test_weekend_is_marked_as_non_school_day(self):
        text = "РАСПИСАНИЕ на 5 декабря 2026 уч.г. Суббота\n9А 9Б 9В 9Г"
        result = parse([FakePage(HEADER + NUMBERS + [w(253.3, 576.7, "Ф-ра")], text)])
        self.assertFalse(result[0]["isSchoolDay"])
        self.assertEqual((result[0]["lessons"][0]["start"], result[0]["lessons"][0]["end"]), (None, None))

    def test_no_class_header_fails(self):
        with self.assertRaises(RuntimeError):
            parse([FakePage([w(70.1, 524.1, "9А")] + NUMBERS)])

    def test_no_lessons_for_class_fails(self):
        with self.assertRaises(RuntimeError):
            parse([FakePage(HEADER + NUMBERS)])

    def test_pdf_document_is_closed_when_parsing_fails(self):
        page = FakePage(
            HEADER + NUMBERS + [w(253.3, 576.7, "Ф-ра")],
            "РАСПИСАНИЕ на 32 декабря 2026 уч.г. Вторник"
        )
        document = FakeDocument([page])
        with mock.patch.object(app.fitz, "open", return_value=document):
            with self.assertRaisesRegex(RuntimeError, "некорректная дата"):
                app.parse_schedule(b"%PDF")
        self.assertTrue(document.closed)


if __name__ == "__main__":
    unittest.main()
