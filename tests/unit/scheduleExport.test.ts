import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockText, mockSave, mockAutoTable } = vi.hoisted(() => ({
  mockText: vi.fn(),
  mockSave: vi.fn(),
  mockAutoTable: vi.fn<(doc: unknown, opts: { body: CellDef[][] }) => void>(),
}));

vi.mock("jspdf", () => ({
  default: class {
    internal = { pageSize: { getWidth: () => 792, getHeight: () => 612 } };
    setFontSize = vi.fn();
    setFont = vi.fn();
    setTextColor = vi.fn();
    text = mockText;
    save = mockSave;
    lastAutoTable = { finalY: 500 };
  },
}));

vi.mock("jspdf-autotable", () => ({ default: mockAutoTable }));

import { generateSchedulePDF } from "@/utils/scheduleExport";
import type { Shift, Employee } from "@/types/scheduling";
import type { CellDef } from "jspdf-autotable";

const makeEmployee = (id: string, name: string, position = "Cook", area?: string): Employee =>
  ({
    id,
    name,
    position,
    area,
    restaurant_id: "r1",
    status: "active",
    is_active: true,
    compensation_type: "hourly",
    hourly_rate: 1500,
    created_at: "",
    updated_at: "",
  }) as Employee;

const makeShift = (employeeId: string, dayOffset: number): Shift =>
  ({
    id: `s-${employeeId}-${dayOffset}`,
    restaurant_id: "r1",
    employee_id: employeeId,
    start_time: `2026-03-${String(24 + dayOffset).padStart(2, "0")}T14:00:00.000Z`,
    end_time: `2026-03-${String(24 + dayOffset).padStart(2, "0")}T22:00:00.000Z`,
    break_duration: 0,
    position: "Cook",
    status: "scheduled",
    is_published: false,
    locked: false,
    created_at: "",
    updated_at: "",
  }) as Shift;

describe("generateSchedulePDF", () => {
  const employees = [
    makeEmployee("e1", "Ana Garcia"),
    makeEmployee("e2", "Bob Smith"),
    makeEmployee("e3", "Carlos Rivera"),
  ];

  const shifts = [
    makeShift("e1", 0),
    makeShift("e2", 0),
    makeShift("e3", 0),
    makeShift("e1", 1),
    makeShift("e2", 1),
  ];

  const baseOptions = {
    shifts,
    employees,
    weekStart: new Date("2026-03-24"),
    weekEnd: new Date("2026-03-30"),
    restaurantName: "Test Restaurant",
  };

  beforeEach(() => {
    mockAutoTable.mockClear();
    mockText.mockClear();
    mockSave.mockClear();
  });

  it("includes all employees when selectedEmployeeIds is not provided", () => {
    generateSchedulePDF(baseOptions);

    expect(mockAutoTable).toHaveBeenCalledTimes(1);
    const body = mockAutoTable.mock.calls[0][1].body;
    expect(body).toHaveLength(3);
  });

  it("filters to only selected employees when selectedEmployeeIds is provided", () => {
    generateSchedulePDF({
      ...baseOptions,
      selectedEmployeeIds: new Set(["e1", "e3"]),
    });

    expect(mockAutoTable).toHaveBeenCalledTimes(1);
    const body = mockAutoTable.mock.calls[0][1].body;
    expect(body).toHaveLength(2);
    const names = body.map((row) => row[0].content);
    expect(names[0]).toContain("Ana Garcia");
    expect(names[1]).toContain("Carlos Rivera");
  });

  it("shows correct staff count in footer when employees are filtered", () => {
    generateSchedulePDF({
      ...baseOptions,
      selectedEmployeeIds: new Set(["e2"]),
    });

    const staffCall = mockText.mock.calls.find(
      (c: unknown[]) => typeof c[0] === "string" && c[0].includes("staff")
    );
    expect(staffCall).toBeDefined();
    expect(staffCall![0]).toContain("1 staff");
  });

  it("produces empty table when selectedEmployeeIds is an empty set", () => {
    generateSchedulePDF({
      ...baseOptions,
      selectedEmployeeIds: new Set(),
    });

    const body = mockAutoTable.mock.calls[0][1].body;
    expect(body).toHaveLength(0);
  });

  describe("areaFilter", () => {
    const areaEmployees = [
      makeEmployee("e1", "Ana Garcia", "Cook", "Wetzel's"),
      makeEmployee("e2", "Bob Smith", "Server", "Bar"),
      makeEmployee("e3", "Carlos Rivera", "Cook", "Wetzel's"),
      makeEmployee("e4", "Diana Prince", "Manager"),  // no area
    ];

    const areaShifts = [
      makeShift("e1", 0),
      makeShift("e2", 0),
      makeShift("e3", 0),
      makeShift("e4", 0),
    ];

    const areaBaseOptions = {
      shifts: areaShifts,
      employees: areaEmployees,
      weekStart: new Date("2026-03-24"),
      weekEnd: new Date("2026-03-30"),
      restaurantName: "Test Restaurant",
    };

    it("narrows rows to employees in the specified area", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "Wetzel's",
      });

      const body = mockAutoTable.mock.calls[0][1].body;
      expect(body).toHaveLength(2);
      // `CellDef.content` is a union type, so the `as string` cast is necessary.
      const names = body.map((row) => row[0].content as string);
      expect(names.some(n => n.includes("Ana Garcia"))).toBe(true);
      expect(names.some(n => n.includes("Carlos Rivera"))).toBe(true);
      expect(names.some(n => n.includes("Bob Smith"))).toBe(false);
      expect(names.some(n => n.includes("Diana Prince"))).toBe(false);
    });

    it("applies AND semantics when both areaFilter and positionFilter are active", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "Wetzel's",
        positionFilter: "Cook",
      });

      const body = mockAutoTable.mock.calls[0][1].body;
      // Only Wetzel's Cooks: Ana Garcia and Carlos Rivera (both match area AND position)
      expect(body).toHaveLength(2);
      // `CellDef.content` is a union type, so the `as string` cast is necessary.
      const names = body.map((row) => row[0].content as string);
      expect(names.some(n => n.includes("Ana Garcia"))).toBe(true);
      expect(names.some(n => n.includes("Carlos Rivera"))).toBe(true);
    });

    it("AND semantics: area matches but position does not → excluded", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "Wetzel's",
        positionFilter: "Server",  // no Wetzel's Servers
      });

      const body = mockAutoTable.mock.calls[0][1].body;
      expect(body).toHaveLength(0);
    });

    it("treats areaFilter 'all' as no-op (all employees retained)", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "all",
      });

      const body = mockAutoTable.mock.calls[0][1].body;
      expect(body).toHaveLength(4);
    });

    it("treats omitted areaFilter as no-op (all employees retained)", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        // no areaFilter key at all
      });

      const body = mockAutoTable.mock.calls[0][1].body;
      expect(body).toHaveLength(4);
    });

    it("excludes employees with no area when an area filter is active", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "Bar",
      });

      const body = mockAutoTable.mock.calls[0][1].body;
      expect(body).toHaveLength(1);
      // `CellDef.content` is a union type, so the `as string` cast is necessary.
      const names = body.map((row) => row[0].content as string);
      expect(names.some(n => n.includes("Bob Smith"))).toBe(true);
      // Diana Prince (no area) must be excluded
      expect(names.some(n => n.includes("Diana Prince"))).toBe(false);
    });

    it("emits combined 'Filtered: <area> · <position>' subtitle when both filters active", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "Wetzel's",
        positionFilter: "Cook",
      });

      // jspdf text() call args are untyped at the mock boundary
      const filteredCall = mockText.mock.calls.find(
        (c: unknown[]) => typeof c[0] === "string" && c[0].startsWith("Filtered:")
      );
      expect(filteredCall).toBeDefined();
      expect(filteredCall![0]).toContain("Wetzel's");
      expect(filteredCall![0]).toContain("Cook");
      expect(filteredCall![0]).toContain("·");
    });

    it("emits 'Filtered: <area>' subtitle when only areaFilter is active", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "Bar",
      });

      // jspdf text() call args are untyped at the mock boundary
      const filteredCall = mockText.mock.calls.find(
        (c: unknown[]) => typeof c[0] === "string" && c[0].startsWith("Filtered:")
      );
      expect(filteredCall).toBeDefined();
      expect(filteredCall![0]).toBe("Filtered: Bar");
    });

    it("emits no area in subtitle when areaFilter is 'all'", () => {
      generateSchedulePDF({
        ...areaBaseOptions,
        areaFilter: "all",
        positionFilter: "Cook",
      });

      // jspdf text() call args are untyped at the mock boundary
      const filteredCall = mockText.mock.calls.find(
        (c: unknown[]) => typeof c[0] === "string" && c[0].startsWith("Filtered:")
      );
      expect(filteredCall).toBeDefined();
      // Should only contain position, not 'all'
      expect(filteredCall![0]).toBe("Filtered: Cook");
      expect(filteredCall![0]).not.toContain("all");
    });
  });
});
