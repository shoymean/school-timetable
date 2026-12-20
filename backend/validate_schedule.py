"""Validate the published timetable JSON before it is deployed."""
import argparse
import json
import re
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

WEEKDAYS = (
    "Понедельник", "Вторник", "Среда", "Четверг",
    "Пятница", "Суббота", "Воскресенье",
)
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def _parse_timestamp(value, field):
    if not isinstance(value, str):
        raise ValueError(f"{field}: ожидалась строка ISO 8601.")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"{field}: некорректная дата и время.") from exc
    if parsed.tzinfo is None:
        raise ValueError(f"{field}: отсутствует часовой пояс.")
    return parsed.astimezone(timezone.utc)


def validate_payload(payload, now=None, max_age_days=None):
    """Raise ValueError when the payload is unsafe to publish or too old."""
    if not isinstance(payload, dict):
        raise ValueError("Корень JSON должен быть объектом.")
    if payload.get("status") != "ok":
        raise ValueError("Публиковать можно только расписание со status='ok'.")
    if payload.get("class") != "9Г":
        raise ValueError("Неожиданный класс расписания.")
    if not isinstance(payload.get("days"), list) or not payload["days"]:
        raise ValueError("Список days пуст или имеет неверный тип.")

    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    current = current.astimezone(timezone.utc)
    updated = _parse_timestamp(payload.get("updatedAt"), "updatedAt")
    age = current - updated
    if age < -timedelta(minutes=5):
        raise ValueError("updatedAt находится в будущем.")
    if max_age_days is not None and age > timedelta(days=max_age_days):
        raise ValueError(
            f"Расписание устарело: последняя успешная загрузка старше {max_age_days} дн."
        )

    dates = []
    seen_dates = set()
    for day_index, day in enumerate(payload["days"]):
        prefix = f"days[{day_index}]"
        if not isinstance(day, dict):
            raise ValueError(f"{prefix}: ожидался объект.")
        raw_date = day.get("date")
        if not isinstance(raw_date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_date):
            raise ValueError(f"{prefix}.date: expected YYYY-MM-DD format.")
        try:
            parsed_date = date.fromisoformat(raw_date)
        except ValueError as exc:
            raise ValueError(f"{prefix}.date: некорректная дата.") from exc
        if raw_date in seen_dates:
            raise ValueError(f"Обнаружена повторяющаяся дата: {raw_date}.")
        seen_dates.add(raw_date)
        dates.append(raw_date)
        if day.get("weekday") != WEEKDAYS[parsed_date.weekday()]:
            raise ValueError(f"{prefix}: дата и день недели не совпадают.")
        if not isinstance(day.get("isSchoolDay"), bool):
            raise ValueError(f"{prefix}.isSchoolDay: ожидалось логическое значение.")
        if not isinstance(day.get("warnings", []), list):
            raise ValueError(f"{prefix}.warnings: ожидался список.")
        lessons = day.get("lessons")
        if not isinstance(lessons, list):
            raise ValueError(f"{prefix}.lessons: ожидался список.")
        if day["isSchoolDay"] and not lessons:
            raise ValueError(f"{prefix}: учебный день не содержит уроков.")

        seen_numbers = set()
        for lesson_index, lesson in enumerate(lessons):
            lesson_prefix = f"{prefix}.lessons[{lesson_index}]"
            if not isinstance(lesson, dict):
                raise ValueError(f"{lesson_prefix}: ожидался объект.")
            number = lesson.get("number")
            if isinstance(number, bool) or not isinstance(number, int) or not 0 <= number <= 12:
                raise ValueError(f"{lesson_prefix}.number: допустимы целые числа от 0 до 12.")
            if number in seen_numbers:
                raise ValueError(f"{prefix}: повторяется номер урока {number}.")
            seen_numbers.add(number)
            if not isinstance(lesson.get("subject"), str) or not lesson["subject"].strip():
                raise ValueError(f"{lesson_prefix}.subject: предмет не указан.")
            notes = lesson.get("notes", [])
            if (not isinstance(notes, list) or
                    any(not isinstance(note, str) or not note.strip() for note in notes)):
                raise ValueError(f"{lesson_prefix}.notes: ожидался список непустых строк.")
            start, end = lesson.get("start"), lesson.get("end")
            if (start is None) != (end is None):
                raise ValueError(f"{lesson_prefix}: начало и конец должны быть указаны вместе.")
            if start is not None:
                if not isinstance(start, str) or not TIME_RE.fullmatch(start):
                    raise ValueError(f"{lesson_prefix}.start: неверный формат HH:MM.")
                if not isinstance(end, str) or not TIME_RE.fullmatch(end):
                    raise ValueError(f"{lesson_prefix}.end: неверный формат HH:MM.")
                if time.fromisoformat(end) <= time.fromisoformat(start):
                    raise ValueError(f"{lesson_prefix}: конец урока должен быть позже начала.")

    if dates != sorted(dates):
        raise ValueError("Дни расписания должны быть отсортированы по дате.")
    return {
        "days": len(payload["days"]),
        "lessons": sum(len(day["lessons"]) for day in payload["days"]),
        "updated_at": payload["updatedAt"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?", default="docs/schedule.json")
    parser.add_argument("--max-age-days", type=int)
    args = parser.parse_args()
    if args.max_age_days is not None and args.max_age_days < 0:
        parser.error("--max-age-days не может быть отрицательным")
    try:
        payload = json.loads(Path(args.path).read_text(encoding="utf-8"))
        result = validate_payload(payload, max_age_days=args.max_age_days)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"Проверка расписания не пройдена: {exc}", file=sys.stderr)
        return 1
    print(
        f"Расписание проверено: {result['days']} дн., "
        f"{result['lessons']} уроков; updatedAt={result['updated_at']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
