import crypto from "node:crypto";
const random = (bytes=32) => crypto.randomBytes(bytes).toString("base64url");
console.log(`DEVICE_TOKEN_SECRET=${random(48)}`);
console.log(`DEVICE_HASH_PEPPER=${random(48)}`);
console.log(`LICENSE_HASH_PEPPER=${random(48)}`);
console.log(`LICENSE_ENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}`);
console.log(`ADMIN_SESSION_SECRET=${random(48)}`);
console.log(`LEMONSQUEEZY_WEBHOOK_SECRET=${random(32)}`);
