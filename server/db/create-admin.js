// Creates the first admin, or promotes an existing account to admin.
//   npm run db:create-admin -- <username> <password>
//   npm run db:create-admin -- <existing-username>        (promote only)
const bcrypt = require('bcryptjs');
const pool = require('./pool');

async function main() {
  const [username, password] = process.argv.slice(2);
  if (!username) {
    console.log('Usage: npm run db:create-admin -- <username> [<password>]');
    process.exitCode = 1;
    return;
  }

  const existing = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
  if (existing.rows.length) {
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [existing.rows[0].id]);
    console.log(`${username} is now an admin.`);
    return;
  }
  if (!password || password.length < 6) {
    console.log('New user: give a password of at least 6 characters.');
    process.exitCode = 1;
    return;
  }
  await pool.query(
    "INSERT INTO users (username, password, role) VALUES ($1, $2, 'admin')",
    [username, await bcrypt.hash(password, 10)]
  );
  console.log(`Created admin ${username}.`);
}

main()
  .catch((err) => {
    console.error('Error:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
