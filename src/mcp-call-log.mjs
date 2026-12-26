import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export function createMcpCallLog(directory, { now = Date.now } = {}) {
  const file = path.join(directory, "mcp-calls.sqlite");
  let database;
  let retentionDays = 30;
  let cleanupDay = "";
  function db() {
    if (database) return database;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const connection = new DatabaseSync(file);
    try {
      if (process.platform !== "win32") fs.chmodSync(file, 0o600);
      connection.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA auto_vacuum = INCREMENTAL;
        CREATE TABLE IF NOT EXISTS mcp_log_settings (
          id INTEGER PRIMARY KEY CHECK(id=1),
          retentionDays INTEGER NOT NULL,
          cleanupDay TEXT NOT NULL
        );
        INSERT OR IGNORE INTO mcp_log_settings VALUES (1,30,'');
        CREATE TABLE IF NOT EXISTS mcp_calls (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          time INTEGER NOT NULL,
          tool TEXT NOT NULL,
          siteToolName TEXT NOT NULL DEFAULT '',
          clientName TEXT NOT NULL DEFAULT '',
          clientTitle TEXT NOT NULL DEFAULT '',
          clientVersion TEXT NOT NULL DEFAULT '',
          clientSessionId TEXT NOT NULL DEFAULT '',
          errorMessage TEXT,
          nextAction TEXT,
          httpStatus INTEGER,
          fields TEXT,
          workspaceId TEXT NOT NULL,
          workspace TEXT NOT NULL,
          siteId TEXT NOT NULL,
          site TEXT NOT NULL,
          arguments TEXT NOT NULL,
          status TEXT NOT NULL,
          duration INTEGER,
          errorCode TEXT,
          phase TEXT,
          search TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS mcp_calls_time ON mcp_calls(time DESC, sequence DESC);
        CREATE INDEX IF NOT EXISTS mcp_calls_status_time ON mcp_calls(status, time DESC, sequence DESC);
        UPDATE mcp_calls SET status = 'interrupted' WHERE status = 'running';
      `);
      ({ retentionDays, cleanupDay } = connection
        .prepare(
          "SELECT retentionDays,cleanupDay FROM mcp_log_settings WHERE id=1",
        )
        .get());
      database = connection;
      return database;
    } catch (error) {
      connection.close();
      throw error;
    }
  }
  function transaction(operation) {
    const connection = db();
    connection.exec("BEGIN IMMEDIATE");
    try {
      const result = operation(connection);
      connection.exec("COMMIT");
      return result;
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
  }
  const integer = (value, fallback, minimum, maximum) => {
    const number = Number(value);
    return Number.isFinite(number)
      ? Math.min(maximum, Math.max(minimum, Math.floor(number)))
      : fallback;
  };

  return {
    async start(input) {
      const text = (value) =>
        typeof value === "string" ? value.slice(0, 200) : "";
      const row = {
        id: randomUUID(),
        time: now(),
        tool: text(input.tool),
        siteToolName: text(input.siteToolName),
        clientName: text(input.clientName),
        clientTitle: text(input.clientTitle),
        clientVersion: text(input.clientVersion),
        clientSessionId: text(input.clientSessionId),
        workspaceId: text(input.workspaceId),
        workspace: text(input.workspace),
        siteId: text(input.siteId),
        site: text(input.site),
        arguments: JSON.stringify(input.arguments ?? {}),
      };
      const date = new Date(row.time);
      const today = [
        date.getFullYear(),
        date.getMonth() + 1,
        date.getDate(),
      ].join("-");
      let cleaned = false;
      transaction((connection) => {
        if (cleanupDay !== today) {
          connection
            .prepare("DELETE FROM mcp_calls WHERE time < ?")
            .run(row.time - retentionDays * 86400000);
          connection
            .prepare("UPDATE mcp_log_settings SET cleanupDay=? WHERE id=1")
            .run(today);
          cleaned = true;
        }
        connection
          .prepare(
            `
          INSERT INTO mcp_calls
            (id,time,tool,workspaceId,workspace,siteId,site,arguments,siteToolName,clientName,clientTitle,clientVersion,clientSessionId,status,search)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'running', ?)
        `,
          )
          .run(
            row.id,
            row.time,
            row.tool,
            row.workspaceId,
            row.workspace,
            row.siteId,
            row.site,
            row.arguments,
            row.siteToolName,
            row.clientName,
            row.clientTitle,
            row.clientVersion,
            row.clientSessionId,
            [row.tool, row.siteToolName, row.workspace, row.site, row.clientName, row.clientTitle, row.clientVersion, row.clientSessionId]
              .join("\n")
              .toLowerCase(),
          );
      });
      if (cleaned) cleanupDay = today;
      return row.id;
    },
    async finish({
      id,
      duration,
      errorCode,
      phase,
      errorMessage,
      nextAction,
      httpStatus,
      fields,
    }) {
      db()
        .prepare(
          `
        UPDATE mcp_calls SET status=?, duration=?, errorCode=?, phase=?, errorMessage=?, nextAction=?, httpStatus=?, fields=?
        WHERE id=? AND status='running'
      `,
        )
        .run(
          errorCode ? "failed" : "success",
          Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : 0,
          errorCode
            ? /^[A-Z_]{1,80}$/.test(errorCode)
              ? errorCode
              : "TOOL_ERROR"
            : null,
          errorCode
            ? /^[a-z_]{1,40}$/.test(phase || "")
              ? phase
              : "unknown"
            : null,
          errorCode ? String(errorMessage || "").slice(0, 8000) : null,
          errorCode ? String(nextAction || "").slice(0, 2000) : null,
          Number.isInteger(httpStatus) ? httpStatus : null,
          errorCode ? JSON.stringify(fields || []) : null,
          id,
        );
    },
    async list(options = {}) {
      const search = String(options.search || "")
        .slice(0, 200)
        .toLowerCase();
      const where = [];
      const values = [];
      if (options.status) {
        where.push("status = ?");
        values.push(String(options.status));
      }
      for (const key of ["id","workspaceId","siteId","tool","siteToolName","errorCode","clientSessionId"]) {
        if (options[key] !== undefined) { where.push(`${key} = ?`); values.push(String(options[key])); }
      }
      for (const [key,column,operator] of [["startTime","time",">="],["endTime","time","<="],["minDurationMs","duration",">="]]) {
        if (options[key] !== undefined) { where.push(`${column} ${operator} ?`); values.push(options[key]); }
      }
      if (options.client) {
        where.push("instr(lower(clientName || char(10) || clientTitle || char(10) || clientVersion), ?) > 0");
        values.push(String(options.client).toLowerCase());
      }
      if (search) {
        where.push("instr(search, ?) > 0");
        values.push(search);
      }
      const clause = where.length ? " WHERE " + where.join(" AND ") : "";
      const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      const limit = integer(options.limit, 50, 1, 100);
      return transaction((connection) => {
        const { total } = connection
          .prepare("SELECT count(*) AS total FROM mcp_calls" + clause)
          .get(...values);
        const rows = connection
          .prepare(
            `
          SELECT id,time,tool,siteToolName,clientName,clientTitle,clientVersion,clientSessionId,workspaceId,workspace,siteId,site,${options.includeArguments === false ? "" : "arguments,"}status,duration,errorCode,phase,errorMessage,nextAction,httpStatus,fields
          FROM mcp_calls ${clause} ORDER BY time DESC, sequence DESC LIMIT ? OFFSET ?
        `,
          )
          .all(...values, limit, offset)
          .map((row) => ({
            ...row,
            ...(options.includeArguments === false ? {} : { arguments: JSON.parse(row.arguments) }),
            fields: row.fields ? JSON.parse(row.fields) : [],
            ...(row.duration === null ? { duration: undefined } : {}),
          }));
        return { rows, total, directory, file };
      });
    },
    async settings() {
      db();
      return { retentionDays, file };
    },
    async configure(input) {
      if (
        !Number.isInteger(input.retentionDays) ||
        input.retentionDays < 1 ||
        input.retentionDays > 3650
      ) {
        throw new Error("日志保留天数须为 1 至 3650 的整数");
      }
      db()
        .prepare(
          "UPDATE mcp_log_settings SET retentionDays=?, cleanupDay='' WHERE id=1",
        )
        .run(input.retentionDays);
      retentionDays = input.retentionDays;
      cleanupDay = "";
      return { retentionDays, file };
    },
    async clear() {
      db().exec("DROP TABLE mcp_calls;");
      database.close();
      database = undefined;
      db().exec("PRAGMA incremental_vacuum;");
      return { cleared: true };
    },
    async close() {
      database?.close();
      database = undefined;
    },
  };
}
