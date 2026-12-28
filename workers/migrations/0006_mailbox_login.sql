CREATE TABLE mailbox_credentials (
  mailboxId TEXT PRIMARY KEY NOT NULL REFERENCES mailboxes(id),
  userId TEXT NOT NULL UNIQUE REFERENCES users(id),
  passwordHash TEXT,
  inviteHash TEXT UNIQUE,
  inviteExpiresAt INTEGER
);
CREATE TABLE login_limits (
  key TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL
);
