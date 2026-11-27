import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { DbTableIcon } from './DbTableIcon';
import {
  DB_TABLE_ICON_KINDS,
  DB_TABLE_ICON_TONES,
  type DbTableIconKind,
  resolveDbTableIconKind,
} from './dbTableResolver';

describe('resolveDbTableIconKind', () => {
  it('resolves real-world IoT / tunnel safety schema tables accurately', () => {
    const cases: ReadonlyArray<[string, DbTableIconKind]> = [
      ['dj_location_track_202611', 'location'],
      ['dj_location_track_default', 'location'],
      ['dj_map_element', 'location'],
      ['dj_area', 'location'],
      ['dj_workpoint', 'location'],
      ['dj_notice', 'message'],
      ['dj_tag_card_voice_message', 'message'],
      ['dj_participating_enterprise', 'org'],
      ['dj_team', 'org'],
      ['dj_department', 'org'],
      ['dj_person_gate_permission', 'auth'],
      ['dj_vehicle_gate_permission', 'auth'],
      ['dj_personnel', 'user'],
      ['dj_user', 'user'],
      ['dj_visitor', 'user'],
      ['dj_project', 'project'],
      ['dj_project_enterprise', 'relation'],
      ['dj_user_project', 'relation'],
      ['dj_subject_device_binding', 'relation'],
      ['dj_safety_distance_record', 'alarm'],
      ['dj_alarm_record', 'alarm'],
      ['dj_setting', 'config'],
      ['dj_subject_roster_history', 'log_event'],
      ['dj_access_event', 'log_event'],
      ['dj_tag_card_current', 'iot_device'],
      ['dj_device', 'iot_device'],
      ['dj_training_content', 'content'],
      ['dj_vehicle', 'vehicle'],
      ['dj_attendance_record', 'schedule'],
    ];

    for (const [tableName, expected] of cases) {
      expect(resolveDbTableIconKind(tableName), tableName).toBe(expected);
    }
  });

  it('covers all 24 semantic database icon categories and falls back cleanly', () => {
    const sampleByKind: Record<DbTableIconKind, [string, boolean?]> = {
      view: ['active_orders', true],
      relation: ['sys_user_role_rel'],
      auth: ['oauth_access_tokens'],
      user: ['t_customer_profile'],
      org: ['tenant_organizations'],
      alarm: ['security_incident_alerts'],
      iot_device: ['edge_sensor_nodes'],
      vehicle: ['logistics_shipments'],
      location: ['warehouse_geofence_zones'],
      project: ['sprint_workorder_tasks'],
      finance: ['billing_invoice_payments'],
      commerce: ['mall_product_inventory'],
      schedule: ['employee_shift_calendar'],
      message: ['webhook_notifications'],
      content: ['cms_knowledge_articles'],
      media: ['user_avatar_attachments'],
      log_event: ['payment_audit_logs'],
      analytics: ['daily_usage_metrics'],
      config: ['app_feature_preferences'],
      tag_category: ['product_category_tags'],
      ai_vector: ['rag_document_embeddings'],
      migration_sys: ['_prisma_migrations'],
      archive_partition: ['orders_2024_archive'],
      table: ['custom_foobar_xyz'],
    };

    for (const kind of DB_TABLE_ICON_KINDS) {
      const [name, isView] = sampleByKind[kind];
      expect(resolveDbTableIconKind(name, isView), `${kind}: ${name}`).toBe(kind);
    }

    expect(resolveDbTableIconKind('v_monthly_revenue')).toBe('view');
    expect(resolveDbTableIconKind('UserRoleMap')).toBe('relation');
    expect(resolveDbTableIconKind('dj_floor_map')).toBe('location');
    expect(resolveDbTableIconKind('')).toBe('table');
  });

  it('renders valid SVG markup and tone metadata for every icon kind', () => {
    const sampleNames = [
      'v_summary',
      'user_role',
      'permissions',
      'users',
      'departments',
      'alarms',
      'devices',
      'vehicles',
      'locations',
      'projects',
      'payments',
      'orders',
      'schedules',
      'messages',
      'articles',
      'attachments',
      'audit_logs',
      'daily_metrics',
      'settings',
      'categories',
      'vector_embeddings',
      'schema_migrations',
      'users_backup',
      'misc_alpha_beta',
    ];

    const seenKinds = new Set<string>();
    for (const name of sampleNames) {
      const kind = resolveDbTableIconKind(name);
      seenKinds.add(kind);
      const html = renderToStaticMarkup(<DbTableIcon tableName={name} size={14} />);
      expect(html).toContain(`data-db-table-kind="${kind}"`);
      expect(html).toContain(`data-file-tone="${DB_TABLE_ICON_TONES[kind]}"`);
      expect(html).toMatch(/<(?:path|rect|circle)/);
    }

    expect(seenKinds.size).toBe(DB_TABLE_ICON_KINDS.length);
  });
});
