const db = require('../database/db');
const { hashPassword } = require('./auth');

async function createUsers() {
    const users = [
        { username: 'you', password: '1234', full_name: 'مدير النظام', role: 'manager' },
        { username: 'Ay', password: '1234', full_name: 'موظف المبيعات', role: 'sales' },
        { username: 'M', password: '1234', full_name: 'موظف المخزن والمشتريات', role: 'store' }
    ];

    const insert = db.prepare(`
        INSERT OR IGNORE INTO users
        (username, password_hash, full_name, role)
        VALUES (?, ?, ?, ?)
    `);

    for (const user of users) {
        const passwordHash = await hashPassword(user.password);
        const result = insert.run(
            user.username,
            passwordHash,
            user.full_name,
            user.role
        );

        console.log(
            result.changes ? `Created: ${user.username}` : `Already exists: ${user.username}`
        );
    }

    db.close();
}

createUsers().catch(error => {
    console.error('User setup failed:', error);
    db.close();
    process.exitCode = 1;
});
