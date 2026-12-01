-- First two full Beijing calendar days after initialization + 15 min propagation.
WITH RECURSIVE
first_day(t) AS (
  SELECT (unixepoch(date(started_ms / 1000 + 900, 'unixepoch', '+8 hours',
    '+1 day')) - 8 * 3600) * 1000 FROM probe_start WHERE id = 1
),
days(t) AS (SELECT t FROM first_day UNION ALL SELECT t + 86400000 FROM first_day),
hours(h) AS (VALUES (9), (11), (13), (14), (16), (22)),
expected(t) AS (SELECT t + (h * 60 + 37) * 60000 FROM days CROSS JOIN hours)
SELECT datetime(t / 1000, 'unixepoch', '+8 hours') AS planned_beijing,
       datetime(observed_ms / 1000, 'unixepoch', '+8 hours') AS observed_beijing,
       round((observed_ms - t) / 60000.0, 2) AS delay_minutes,
       CASE WHEN observed_ms <= t + 1800000 THEN 'on_time'
            WHEN observed_ms IS NOT NULL THEN 'late'
            WHEN unixepoch() * 1000 <= t + 10800000 THEN 'pending'
            ELSE 'missed' END AS status
FROM expected LEFT JOIN probe_slots ON planned_ms = t ORDER BY t;
