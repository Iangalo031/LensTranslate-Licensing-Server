const required = [
  "DATABASE_URL","DEVICE_TOKEN_SECRET","DEVICE_HASH_PEPPER","LICENSE_HASH_PEPPER",
  "LICENSE_ENCRYPTION_KEY","LINGVANEX_API_KEY","ADMIN_EMAIL","ADMIN_PASSWORD_HASH","ADMIN_SESSION_SECRET"
];
let bad = false;
for (const key of required) {
  const value = process.env[key] || "";
  if (!value) { console.error(`MISSING ${key}`); bad = true; }
  else console.log(`OK ${key}`);
}
if (bad) process.exit(1);
