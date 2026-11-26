import { describe, expect, it } from 'vitest';

import type { DbCellValue, DbTableMeta, QueryColumnMeta } from '@/core/contracts/generated';
import {
  buildColumnHeaderTooltip,
  buildTableDdlSnippet,
  computeDefaultColumnWidth,
  formatCellCopyText,
  formatColumnValues,
  formatRowsAs,
  formatTimestampDual,
  isSensitiveColumnName,
  maskSensitiveValue,
} from './privacyMask';

describe('database privacy masking and formatting helpers', () => {
  it('masks sensitive column values while preserving non-sensitive fields', () => {
    expect(isSensitiveColumnName('user_email')).toBe(true);
    expect(isSensitiveColumnName('phone')).toBe(true);
    expect(isSensitiveColumnName('api_key')).toBe(true);
    expect(isSensitiveColumnName('username')).toBe(false);

    expect(maskSensitiveValue('email', 'alice@example.com')).toBe('a***@example.com');
    expect(maskSensitiveValue('phone', '13800138000')).toBe('13***00');
    expect(maskSensitiveValue('password', 'abc')).toBe('****');
    expect(maskSensitiveValue('username', 'alice')).toBe('alice');
  });

  it('formats rows as masked markdown, json, csv, and sql insert', () => {
    const cols: QueryColumnMeta[] = [
      {
        name: 'id',
        dataType: 'int',
        isPrimaryKey: true,
        fkTargetSchema: null,
        fkTargetTable: null,
        fkTargetColumn: null,
        nullable: false,
        comment: null,
      },
      {
        name: 'email',
        dataType: 'text',
        isPrimaryKey: false,
        fkTargetSchema: null,
        fkTargetTable: null,
        fkTargetColumn: null,
        nullable: true,
        comment: '用户邮箱',
      },
    ];
    const rows: DbCellValue[][] = [
      [
        { cellType: 'int', text: '1', isNull: false },
        { cellType: 'text', text: 'bob@acme.dev', isNull: false },
      ],
    ];

    const masked = formatRowsAs('ai-masked', cols, rows, 'users');
    expect(masked).toContain('b***@acme.dev');
    expect(masked).not.toContain('bob@acme.dev');

    const sql = formatRowsAs('sql', cols, rows, 'users');
    expect(sql).toBe('INSERT INTO "users" ("id", "email") VALUES (1, \'bob@acme.dev\');');

    const json = formatRowsAs('json', cols, rows, 'users');
    expect(json).toContain('"email": "bob@acme.dev"');
  });

  it('formats unix timestamps in both local and utc', () => {
    const dual = formatTimestampDual('1700000000');
    expect(dual).not.toBeNull();
    expect(dual?.utc).toBe('2023-11-14T22:13:20.000Z');
  });

  it('synthesizes CREATE TABLE DDL when ddl field is absent', () => {
    const tbl: DbTableMeta = {
      schema: 'main',
      name: 'orders',
      kind: 'table',
      columns: [
        {
          name: 'id',
          dataType: 'INTEGER',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: true,
          defaultValue: null,
          comment: null,
        },
      ],
      foreignKeys: [],
      indexes: [],
      triggers: [],
      ddl: null,
      estimatedRows: null,
    };
    expect(buildTableDdlSnippet(tbl)).toContain('CREATE TABLE orders');
  });

  it('formats cell copy text and column value lists cleanly', () => {
    expect(formatCellCopyText({ cellType: 'null', text: null, isNull: true })).toBe('NULL');
    expect(formatCellCopyText({ cellType: 'text', text: 'east-zone', isNull: false })).toBe(
      'east-zone',
    );
    const rows: DbCellValue[][] = [
      [
        { cellType: 'int', text: '5', isNull: false },
        { cellType: 'text', text: 'east', isNull: false },
      ],
      [
        { cellType: 'int', text: '6', isNull: false },
        { cellType: 'null', text: null, isNull: true },
      ],
    ];
    expect(formatColumnValues(1, rows)).toBe('east\nNULL');

    const tip = buildColumnHeaderTooltip(
      {
        name: 'pile_number',
        dataType: 'character varying(64)',
        isPrimaryKey: false,
        fkTargetSchema: null,
        fkTargetTable: null,
        fkTargetColumn: null,
        nullable: true,
        comment: '区域桩号编号',
      },
      undefined,
      {
        formatType: (tp) => `类型: ${tp}`,
        formatComment: (cm) => `注释: ${cm}`,
        formatFk: (tg) => `外键: ${tg}`,
        nullable: '可空',
        notNull: '非空',
        primaryKey: '主键',
      },
    );
    expect(tip).toBe('pile_number\n类型: character varying(64) · 可空\n注释: 区域桩号编号');
    expect(computeDefaultColumnWidth('total_designed_length', 'numeric')).toBeGreaterThan(180);
  });
});
