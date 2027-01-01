// Preloaded into test servers (node -r): turns off the once-a-minute session scheduler, so
// several test servers sharing one database never start or end anyone's scheduled sessions.
require('node-cron').schedule = () => ({ stop() { } });
