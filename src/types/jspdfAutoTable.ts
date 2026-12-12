import type { jsPDF } from 'jspdf';
import type { Table } from 'jspdf-autotable';

/** A jsPDF document. jspdf-autotable stores the last table that it drew on the document. */
export type JsPdfWithAutoTable = jsPDF & { lastAutoTable?: Table };
