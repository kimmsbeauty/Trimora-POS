// @vitest-environment node
//
// A new business (pet or otherwise) starts with VAT OFF. The switch lives on salon_settings.tax_enabled, whose
// column default is false, and every code path that creates a business inserts only salon_id into salon_settings,
// so it takes that default. An owner who is VAT-registered turns it on in Settings. These checks fail if someone
// later adds a default of true or seeds tax_enabled = true when a business is created.
import fs from "fs";
import path from "path";

var MIG = path.join(process.cwd(), "supabase/migrations");
var files = fs.readdirSync(MIG).filter(function (f) { return f.endsWith(".sql"); });

describe("VAT is off by default for new businesses", function () {
  it("the column default is false and never changed to true", function () {
    var src = fs.readFileSync(path.join(MIG, "068_add_tax_settings_to_salon_settings.sql"), "utf8");
    expect(src).toMatch(/tax_enabled boolean NOT NULL DEFAULT false/i);
    files.forEach(function (f) {
      var text = fs.readFileSync(path.join(MIG, f), "utf8");
      expect(text).not.toMatch(/alter column tax_enabled set default true/i);
    });
  });
  it("no migration creates a salon_settings row with tax switched on", function () {
    files.forEach(function (f) {
      var text = fs.readFileSync(path.join(MIG, f), "utf8");
      var inserts = text.match(/insert into (public\.)?salon_settings[^;]*;/gi) || [];
      inserts.forEach(function (stmt) { expect(stmt).not.toMatch(/tax_enabled/i); });
    });
  });
});
