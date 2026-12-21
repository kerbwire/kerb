import { db, migrate } from '../src/db/db';

const connection = await db();
try {
  await migrate(connection);
  console.log('Database migrations applied.');
} finally {
  await connection.close();
}
