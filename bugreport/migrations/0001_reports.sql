CREATE TABLE packets (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  received INTEGER NOT NULL,
  events TEXT
);
CREATE INDEX packets_received ON packets(received);

CREATE TABLE daily (
  day INTEGER NOT NULL,
  code TEXT NOT NULL,
  panel TEXT NOT NULL,
  awg TEXT NOT NULL,
  os TEXT NOT NULL,
  os_version TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, code, panel, awg, os, os_version)
) WITHOUT ROWID;

CREATE TRIGGER aggregate_packet AFTER INSERT ON packets BEGIN
  INSERT INTO daily (day, code, panel, awg, os, os_version, count)
  SELECT NEW.received / 86400000, value ->> '$.code', value ->> '$.panel',
         value ->> '$.awg', value ->> '$.os', value ->> '$.osVersion', value ->> '$.count'
    FROM json_each(NEW.events) WHERE 1
  ON CONFLICT(day, code, panel, awg, os, os_version) DO UPDATE SET count = count + excluded.count;
END;
