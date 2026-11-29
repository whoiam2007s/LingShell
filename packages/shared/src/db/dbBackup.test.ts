import { describe, expect, it } from 'vitest'
import { backupFileName, backupListCommand, backupSpaceCheck, backupStartCommand, backupsToPrune, checkBackupOpts, isBackupDir, isBackupName, parseBackupList, sanitizeBackupSchedule, canRestore, preRestoreFileName, restoreCommand, countObjectsCommand } from './dbBackup.js'
import type { DbConn } from './dbQuick.js'

const my: DbConn = { id: 'm', name: '订单库', hostKey: 'h', kind: 'mysql', via: 'client', database: 'shop' }

describe('数据库备份（纯逻辑）', () => {
  it('文件名：库名-日期-时间 + 扩展名；中文连接名退回类型', () => {
    expect(backupFileName(my, 'shop', new Date(2026, 9, 18, 3, 4, 5))).toBe('shop-20261018-030405.sql.gz')
    expect(backupFileName({ ...my, kind: 'redis' }, undefined, new Date(2026, 0, 2, 0, 0, 0))).toBe('redis-20260102-000000.rdb.gz')
  })
  it('备份命令：SQLite 整库 gzip（不能落到 Redis 分支去导 rdb）', () => {
    const sq: DbConn = { id: 's', name: '本地 SQLite', hostKey: 'local', kind: 'sqlite', via: 'client', file: '/data/shop.db' }
    const cmd = backupStartCommand(sq, { dir: '~/bk' }, 'shop-20261128-120000.db.gz')
    expect(cmd).toContain('gzip -c')                    // 整库 gzip，不需要 sqlite3 .backup
    expect(cmd).toContain('/data/shop.db')
    expect(cmd).not.toContain('redis-cli')
    expect(cmd).toContain('| cat > "$1.part"')          // 已经是压缩流，别再 gzip 一次
  })
  it('目录校验：绝对路径或 ~，不许 ..、空格、分号', () => {
    expect(['~/b', '/data/bk', '~'].every(isBackupDir)).toBe(true)
    expect(['b', '/a/../etc', '/a b', '/a;rm', ''].some(isBackupDir)).toBe(false)
  })
  it('选项：库名必填（Redis 除外），表名只许安全字符', () => {
    expect(checkBackupOpts({ ...my, database: undefined }, { dir: '~/b' })).toMatch(/库名/)
    expect(checkBackupOpts(my, { dir: '~/b', tables: ['a', 'b c'] })).toMatch(/表名/)
    expect(checkBackupOpts(my, { dir: '~/b', tables: [' t1 ', ''] })).toEqual({ dir: '~/b', database: 'shop', tables: ['t1'], routines: true })
  })
  it('空间判断：不够拦下，不到两倍提示', () => {
    expect(backupSpaceCheck(100 << 20, 200 << 20).blocked).toMatch(/不够/)
    expect(backupSpaceCheck(300 << 20, 200 << 20).warn).toMatch(/偏紧/)
    expect(backupSpaceCheck(1 << 30, 200 << 20)).toEqual({})
    expect(backupSpaceCheck(undefined, 1)).toEqual({})
  })
  it('列表只认本功能生成的文件名（含 MongoDB .archive.gz）', () => {
    expect(parseBackupList('100\t1700000000\tshop-20261018-030405.sql.gz\n5\t1\tnotes.txt\n7\t2\tx.sql.gz\n').map((f) => f.name)).toEqual(['shop-20261018-030405.sql.gz'])
    expect(parseBackupList('9\t1700000000\tapp-20261018-030405.archive.gz').map((f) => f.name)).toEqual(['app-20261018-030405.archive.gz'])
    expect(backupListCommand('/b')).toContain('*.archive.gz')
  })
  it('保留份数：同库同类型的按时间新→旧留 keep 份，别的库不动', () => {
    const f = (name: string) => ({ name, size: 1, at: 0 })
    const files = ['shop-20261016-030000.sql.gz', 'shop-20261018-030000.sql.gz', 'shop-20261017-030000.sql.gz', 'crm-20261001-030000.sql.gz', 'shopx-20261001-030000.sql.gz'].map(f)
    expect(backupsToPrune(files, my, 'shop', 2)).toEqual(['shop-20261016-030000.sql.gz'])
    expect(backupsToPrune(files, my, 'shop', 5)).toEqual([])
  })
  it('计划校验', () => {
    expect(sanitizeBackupSchedule({ enabled: true, when: { kind: 'daily', time: '03:00' }, keep: 7, opts: { dir: '~/b' } }, my)).toMatchObject({ connId: 'm', enabled: true, keep: 7, opts: { database: 'shop' } })
    expect(sanitizeBackupSchedule({ when: { kind: 'daily', time: '25:00' }, keep: 7, opts: { dir: '~/b' } }, my)).toMatch(/HH:MM/)
    expect(sanitizeBackupSchedule({ when: { kind: 'interval', hours: 6 }, keep: 0, opts: { dir: '~/b' } }, my)).toMatch(/保留份数/)
  })
})

describe('数据库还原（纯逻辑）', () => {
  it('MySQL / PostgreSQL / MongoDB 放开，Redis 仍不支持（rdb 要停服务替换文件）', () => {
    expect(canRestore('mysql')).toBe(true)
    expect(canRestore('postgres')).toBe(true)
    expect(canRestore('mongo')).toBe(true)
    expect(canRestore('redis')).toBe(false)
  })

  it('还原前快照命名仍符合备份文件名规则，且带 prerestore', () => {
    const n = preRestoreFileName(my, 'shop', new Date(2026, 9, 18, 3, 4, 5))
    expect(n).toBe('shop-prerestore-20261018-030405.sql.gz')
    expect(isBackupName(n)).toBe(true)
  })

  it('还原命令：gunzip 管道进 mysql，密码走 stdin 不进命令行', () => {
    const cmd = restoreCommand(my, '~/bak/shop-20261018-030405.sql.gz', 'shop')
    expect(cmd).toContain('gunzip -c')
    expect(cmd).toContain('mysql')
    expect(cmd).toContain("'shop'")
    expect(cmd).toContain('MYSQL_PWD')
    expect(cmd).not.toMatch(/--password=/)
    expect(cmd).toContain('started $f')
  })

  it('还原命令：docker 连接走 docker exec -i 并转发环境变量', () => {
    const c: DbConn = { ...my, via: 'docker', container: 'db1' }
    const cmd = restoreCommand(c, '/b/shop-20261018-030405.sql.gz', 'shop')
    expect(cmd).toContain('docker exec -i')
    expect(cmd).toContain('db1')
  })

  it('还原命令：PG 走 pg_restore --clean，文件从 stdin 读（docker 也能用）', () => {
    const pg: DbConn = { ...my, kind: 'postgres', port: 5432 }
    const cmd = restoreCommand(pg, '/b/shop-20261018-030405.dump', 'shop')
    expect(cmd).toContain('pg_restore')
    expect(cmd).toContain('--clean')
    expect(cmd).toContain('--if-exists')
    expect(cmd).toContain('-d ')
    expect(cmd).toContain('shop')
    expect(cmd).not.toMatch(/-d .* - /)   // 不能把 "-" 当文件名传给 pg_restore（会报「无法打开输入文件 "-"」）
    expect(cmd).toContain('< "$1"')
    expect(cmd).toContain('PGPASSWORD')
    expect(cmd).not.toContain('gunzip')   // -Fc 自带压缩，不需要解压
  })

  it('还原命令：Mongo 走 mongorestore --drop，密码写临时配置不进命令行', () => {
    const mg: DbConn = { ...my, kind: 'mongo', port: 27017 }
    const cmd = restoreCommand(mg, '/b/shop-20261018-030405.archive.gz', '')
    expect(cmd).toContain('mongorestore')
    expect(cmd).toContain('--gzip')
    expect(cmd).toContain('--drop')
    expect(cmd).not.toMatch(/--archive\s+-\s/)   // --archive 不跟值才是 stdin；加单独的 "-" 会报 cannot restore from "-"
    expect(cmd).toContain('MONGO_PWD')
    expect(cmd).toContain('mktemp')       // 密码走临时 YAML（同备份），不拼进命令行
    expect(cmd).not.toMatch(/--password=/)
  })

  it('还原命令：任务结束必须写 .done（漏了就永远显示「进行中」）', () => {
    const cases: [DbConn, string][] = [
      [{ ...my }, '/b/shop-20261018-030405.sql.gz'],
      [{ ...my, kind: 'postgres' }, '/b/shop-20261018-030405.dump'],
      [{ ...my, kind: 'mongo' }, '/b/shop-20261018-030405.archive.gz'],
    ]
    for (const [conn, file] of cases) {
      const cmd = restoreCommand(conn, file, 'shop')
      expect(cmd, conn.kind).toContain('.done')
      expect(cmd, conn.kind).toMatch(/echo ok > "\$1\.done"/)
    }
  })

  it('统计对象数：三种类型各自查表/集合，Redis 拒绝', () => {
    const myCnt = countObjectsCommand(my, 'shop')
    expect(myCnt).toContain('information_schema.tables')
    expect(myCnt).toContain('MYSQL_PWD')
    const pgCnt = countObjectsCommand({ ...my, kind: 'postgres' } as DbConn, 'shop')
    expect(pgCnt).toContain('psql')
    expect(pgCnt).toContain('public')
    expect(pgCnt).toContain('PGPASSWORD')
    const mgCnt = countObjectsCommand({ ...my, kind: 'mongo' } as DbConn, 'shop')
    expect(mgCnt).toContain('mongosh')
    expect(mgCnt).toContain('getCollectionNames')
    expect(mgCnt).toContain('MONGO_PWD')
    expect(() => countObjectsCommand({ ...my, kind: 'redis' } as DbConn, 'shop')).toThrow(/不支持/)
  })

  it('还原命令：类型不支持 / 扩展名对不上 / 非法文件名 / 非法库名都拒绝', () => {
    expect(() => restoreCommand({ ...my, kind: 'redis' } as DbConn, '/b/x-20261018-030405.rdb.gz', '')).toThrow(/不支持/)
    expect(() => restoreCommand({ ...my, kind: 'postgres' } as DbConn, '/b/x-20261018-030405.sql.gz', 'shop')).toThrow(/对不上/)
    expect(() => restoreCommand(my, '/b/notes.txt', 'shop')).toThrow(/文件名/)
    expect(() => restoreCommand(my, '/b/shop-20261018-030405.sql.gz', 'shop; rm -rf /')).toThrow(/库名/)
  })
})
