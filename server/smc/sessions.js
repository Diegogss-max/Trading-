/**
 * Trading Sessions / Killzones (DST-Aware)
 * Identifies active market sessions and killzones dynamically using real IANA timezones
 * (America/New_York & Europe/London) so winter/summer DST shifts never misalign with Santiago (America/Santiago).
 *
 * Sessions:
 * - Asian:    00:00 - 08:00 UTC
 * - London:   08:00 - 17:00 Europe/London
 * - New York: 09:30 - 16:00 America/New_York (11:30 - 18:00 Chile in CLST/EST)
 *
 * Killzones:
 * - Asia Open:    00:00 - 03:00 UTC
 * - Asia Close:   06:00 - 08:00 UTC
 * - London Open:  08:00 - 11:00 Europe/London
 * - NY Open:      09:30 - 12:00 America/New_York (11:30 - 14:00 Chile in CLST/EST)
 * - London Close: 15:00 - 17:00 Europe/London
 * - NY Close:     15:00 - 16:00 America/New_York
 */

const nyFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

const ldnFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/London',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function getZonedMinutes(formatter, date) {
  const parts = formatter.formatToParts(date);
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'hour') hour = parseInt(p.value, 10) % 24;
    if (p.type === 'minute') minute = parseInt(p.value, 10);
  }
  return hour * 60 + minute;
}

const SESSIONS = {
  asian:   { tz: 'UTC', startMin: 0,           endMin: 8 * 60,  label: 'Asia',     color: 'rgba(156, 39, 176, 0.08)' },
  london:  { tz: 'LDN', startMin: 8 * 60,      endMin: 17 * 60, label: 'Londres',  color: 'rgba(33, 150, 243, 0.08)' },
  newYork: { tz: 'NY',  startMin: 9 * 60 + 30, endMin: 16 * 60, label: 'New York', color: 'rgba(255, 152, 0, 0.08)' }
};

const KILLZONES = {
  asiaOpen:    { tz: 'UTC', startMin: 0,           endMin: 3 * 60,  label: 'Asia Open',    color: 'rgba(0, 188, 212, 0.15)' },
  asiaClose:   { tz: 'UTC', startMin: 6 * 60,      endMin: 8 * 60,  label: 'Asia Close',   color: 'rgba(0, 188, 212, 0.15)' },
  londonOpen:  { tz: 'LDN', startMin: 8 * 60,      endMin: 11 * 60, label: 'London Open',  color: 'rgba(33, 150, 243, 0.15)' },
  nyOpen:      { tz: 'NY',  startMin: 9 * 60 + 30, endMin: 12 * 60, label: 'NY Open',      color: 'rgba(255, 152, 0, 0.15)' },
  londonClose: { tz: 'LDN', startMin: 15 * 60,     endMin: 17 * 60, label: 'London Close', color: 'rgba(33, 150, 243, 0.15)' },
  nyClose:     { tz: 'NY',  startMin: 15 * 60,     endMin: 16 * 60, label: 'NY Close',     color: 'rgba(255, 152, 0, 0.15)' }
};

function getMinutesByZone(date) {
  return {
    UTC: date.getUTCHours() * 60 + date.getUTCMinutes(),
    LDN: getZonedMinutes(ldnFormatter, date),
    NY:  getZonedMinutes(nyFormatter, date)
  };
}

function isInRange(val, start, end) {
  if (start <= end) {
    return val >= start && val < end;
  }
  return val >= start || val < end;
}

function getCurrentSession(date = new Date()) {
  const utcHour = date.getUTCHours();
  const zoneMins = getMinutesByZone(date);

  const activeSessions = [];
  const activeKillzones = [];

  for (const [key, session] of Object.entries(SESSIONS)) {
    if (isInRange(zoneMins[session.tz], session.startMin, session.endMin)) {
      activeSessions.push({ id: key, ...session });
    }
  }

  for (const [key, kz] of Object.entries(KILLZONES)) {
    if (isInRange(zoneMins[kz.tz], kz.startMin, kz.endMin)) {
      activeKillzones.push({ id: key, ...kz });
    }
  }

  const isKillzoneActive = activeKillzones.length > 0;

  return {
    utcHour,
    activeSessions,
    activeKillzones,
    isKillzoneActive,
    sessionLabel: activeSessions.map(s => s.label).join(' / ') || 'Off-hours',
    killzoneLabel: activeKillzones.map(k => k.label).join(' / ') || 'Ninguna'
  };
}

function getSessionForTime(timestamp) {
  const date = new Date(timestamp * 1000);
  const zoneMins = getMinutesByZone(date);

  for (const [key, kz] of Object.entries(KILLZONES)) {
    if (isInRange(zoneMins[kz.tz], kz.startMin, kz.endMin)) {
      return { inKillzone: true, killzone: key, ...kz };
    }
  }

  return { inKillzone: false, killzone: null };
}

module.exports = { getCurrentSession, getSessionForTime, SESSIONS, KILLZONES };
