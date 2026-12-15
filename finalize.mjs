// Finish the staged import after the bulk transaction. Multiple cards may share a
// source URL, so keep the distinct URL count separate from the posting total.
import {DatabaseSync} from 'node:sqlite'
const db =new DatabaseSync('data/catalog.sqlite')
db.exec('PRAGMA temp_store=MEMORY;PRAGMA journal_mode=MEMORY;CREATE INDEX IF NOT EXISTS by_day ON facts(day);')
const meta=JSON.parse(db.prepare('select json from metadata').get().json)
meta.unique=db.prepare('select count(distinct url) n from card').get().n
console.log(meta)
db.prepare('update metadata set json=?').run(JSON.stringify(meta))
db.close()
