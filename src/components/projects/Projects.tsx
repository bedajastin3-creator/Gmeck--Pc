
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import {
  BEEM_SENDERS,
  PROJECT_COLORS,
  BeemSender,
  Project,
  ProjectColor,
  ProjectContact,
  MessageTemplate,
  ScheduledMessage,
  ScheduledMessageStatus,
  ScheduledMessageResult,
} from '../types';
import { formatDateTime } from '../utils/formatters';
import {
  FolderKanban, Plus, Search, X, Users, Edit2, Trash2, Download,
  ChevronDown, ChevronUp, MessageSquare, Send, Calendar, Clock,
  CheckCircle2, AlertTriangle, Loader2, Archive, RefreshCw, Copy,
  FileText, Phone, Palette, MoreVertical, CircleDot, Zap, Info,
  Ban, History, PlayCircle, FileDown, FileSpreadsheet,
} from 'lucide-react';

// ─────────────────────────────────────────────────────────────
// Color maps (Tailwind — safe classes only, no dynamic string building)
// ─────────────────────────────────────────────────────────────
const COLOR_MAP: Record<ProjectColor, {
  border: string; bg: string; text: string; ring: string; solid: string; hover: string;
}> = {
  emerald: { border: 'border-emerald-500/30', bg: 'bg-emerald-500/10', text: 'text-emerald-400', ring: 'ring-emerald-500/40', solid: 'bg-emerald-600', hover: 'hover:bg-emerald-500' },
  blue:    { border: 'border-blue-500/30',    bg: 'bg-blue-500/10',    text: 'text-blue-400',    ring: 'ring-blue-500/40',    solid: 'bg-blue-600',    hover: 'hover:bg-blue-500' },
  amber:   { border: 'border-amber-500/30',   bg: 'bg-amber-500/10',   text: 'text-amber-400',   ring: 'ring-amber-500/40',   solid: 'bg-amber-600',   hover: 'hover:bg-amber-500' },
  violet:  { border: 'border-violet-500/30',  bg: 'bg-violet-500/10',  text: 'text-violet-400',  ring: 'ring-violet-500/40',  solid: 'bg-violet-600',  hover: 'hover:bg-violet-500' },
  rose:    { border: 'border-rose-500/30',    bg: 'bg-rose-500/10',    text: 'text-rose-400',    ring: 'ring-rose-500/40',    solid: 'bg-rose-600',    hover: 'hover:bg-rose-500' },
  cyan:    { border: 'border-cyan-500/30',    bg: 'bg-cyan-500/10',    text: 'text-cyan-400',    ring: 'ring-cyan-500/40',    solid: 'bg-cyan-600',    hover: 'hover:bg-cyan-500' },
};

const genId = (prefix: string) =>
  `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const normalizePhone = (value: string): string => {
  let v = String(value || '').trim().replace(/[^\d+]/g, '');
  if (!v) return '';
  if (v.startsWith('+')) v = v.slice(1);
  if (v.startsWith('00')) v = v.slice(2);
  if (v.startsWith('0')) v = '255' + v.slice(1);
  if (!v.startsWith('255')) v = '255' + v;
  return v;
};

const formatPhoneDisplay = (p: string) => {
  const n = normalizePhone(p);
  if (n.startsWith('255') && n.length === 12) return `0${n.slice(3, 6)} ${n.slice(6, 9)} ${n.slice(9)}`;
  return p;
};

const validatePhone = (p: string) => {
  const n = normalizePhone(p);
  return n.length >= 11 && n.startsWith('255');
};

// ─────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────
type TabKey = 'projects' | 'messages' | 'schedule';

export const Projects: React.FC = () => {
  const { currentUser, addToast } = useApp();

  const [activeTab, setActiveTab] = useState<TabKey>('projects');

  // ─── In-memory data (Phase 2: replace with /api fetches) ──
  const [projects, setProjects] = useState<Project[]>([]);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledMessage[]>([]);

  const [loadingData, setLoadingData] = useState(false);

  // Projects tab state
  const [projectSearch, setProjectSearch] = useState('');
  const [isProjectModalOpen, setIsProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [formProjectName, setFormProjectName] = useState('');
  const [formProjectDesc, setFormProjectDesc] = useState('');
  const [formProjectColor, setFormProjectColor] = useState<ProjectColor>('emerald');

  // Project detail modal
  const [openProjectDetailId, setOpenProjectDetailId] = useState<string | null>(null);
  const [contactFormOpen, setContactFormOpen] = useState(false);
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [formContactName, setFormContactName] = useState('');
  const [formContactPhone, setFormContactPhone] = useState('');
  const [formContactNotes, setFormContactNotes] = useState('');

  // Delete confirmation
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [deletingContactId, setDeletingContactId] = useState<string | null>(null);

  // Messages tab state
  const [templateSearch, setTemplateSearch] = useState('');
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<MessageTemplate | null>(null);
  const [formTemplateTitle, setFormTemplateTitle] = useState('');
  const [formTemplateBody, setFormTemplateBody] = useState('');
  const [formTemplateSender, setFormTemplateSender] = useState<BeemSender>(BEEM_SENDERS[0]);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);

  // Schedule tab state
  const [scheduleProjectId, setScheduleProjectId] = useState<string>('');
  const [scheduleSender, setScheduleSender] = useState<BeemSender>(BEEM_SENDERS[0]);
  const [scheduleBody, setScheduleBody] = useState('');
  const [scheduleAt, setScheduleAt] = useState('');
  const [saveAsTemplate, setSaveAsTemplate] = useState(false);
  const [saveTemplateTitle, setSaveTemplateTitle] = useState('');

  // Scheduled list filters
  const [scheduleStatusFilter, setScheduleStatusFilter] = useState<'ALL' | ScheduledMessageStatus>('ALL');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Project detail lookups
  const openProject = useMemo(
    () => projects.find(p => p.id === openProjectDetailId) || null,
    [projects, openProjectDetailId]
  );

  // Filter projects
  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      p =>
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        p.contacts.some(c => c.name.toLowerCase().includes(q) || c.phone.includes(q))
    );
  }, [projects, projectSearch]);

  // Filter templates
  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      t => t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q)
    );
  }, [templates, templateSearch]);

  // Filtered scheduled messages
  const filteredScheduled = useMemo(() => {
    const list = scheduleStatusFilter === 'ALL'
      ? scheduled
      : scheduled.filter(s => s.status === scheduleStatusFilter);
    return [...list].sort((a, b) => {
      // Scheduled first (soonest first), then others newest first
      if (a.status === 'SCHEDULED' && b.status !== 'SCHEDULED') return -1;
      if (b.status === 'SCHEDULED' && a.status !== 'SCHEDULED') return 1;
      return new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime();
    });
  }, [scheduled, scheduleStatusFilter]);

  // ─────────────────────────────────────────────────────────
  // PROJECT CRUD (Phase 1 in-memory)
  // ─────────────────────────────────────────────────────────
  const openCreateProject = () => {
    setEditingProject(null);
    setFormProjectName('');
    setFormProjectDesc('');
    setFormProjectColor('emerald');
    setIsProjectModalOpen(true);
  };

  const openEditProject = (p: Project) => {
    setEditingProject(p);
    setFormProjectName(p.name);
    setFormProjectDesc(p.description || '');
    setFormProjectColor(p.color);
    setIsProjectModalOpen(true);
  };

  const handleSaveProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    if (!formProjectName.trim()) {
      addToast({ type: 'error', title: 'Weka jina la project' });
      return;
    }

    if (editingProject) {
      setProjects(prev =>
        prev.map(p =>
          p.id === editingProject.id
            ? {
                ...p,
                name: formProjectName.trim(),
                description: formProjectDesc.trim() || undefined,
                color: formProjectColor,
                updatedAt: new Date().toISOString(),
              }
            : p
        )
      );
      addToast({ type: 'success', title: 'Project updated' });
    } else {
      // TODO Phase 2: POST /api/projects
      const newProject: Project = {
        id: genId('proj'),
        name: formProjectName.trim(),
        description: formProjectDesc.trim() || undefined,
        color: formProjectColor,
        contacts: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: currentUser.id,
      };
      setProjects(prev => [newProject, ...prev]);
      addToast({ type: 'success', title: 'Project created' });
    }
    setIsProjectModalOpen(false);
  };

  const handleDeleteProject = () => {
    if (!deletingProjectId) return;
    // TODO Phase 2: DELETE /api/projects/:id
    setProjects(prev => prev.filter(p => p.id !== deletingProjectId));
    if (openProjectDetailId === deletingProjectId) setOpenProjectDetailId(null);
    setDeletingProjectId(null);
    addToast({ type: 'info', title: 'Project deleted' });
  };

  // ─────────────────────────────────────────────────────────
  // CONTACT CRUD (nested in project)
  // ─────────────────────────────────────────────────────────
  const resetContactForm = () => {
    setEditingContactId(null);
    setFormContactName('');
    setFormContactPhone('');
    setFormContactNotes('');
    setContactFormOpen(false);
  };

  const openAddContact = () => {
    setEditingContactId(null);
    setFormContactName('');
    setFormContactPhone('');
    setFormContactNotes('');
    setContactFormOpen(true);
  };

  const openEditContact = (c: ProjectContact) => {
    setEditingContactId(c.id);
    setFormContactName(c.name);
    setFormContactPhone(c.phone);
    setFormContactNotes(c.notes || '');
    setContactFormOpen(true);
  };

  const handleSaveContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!openProject) return;
    if (!formContactName.trim()) {
      addToast({ type: 'error', title: 'Weka jina la mtu' });
      return;
    }
    if (!validatePhone(formContactPhone)) {
      addToast({ type: 'error', title: 'Namba si sahihi', description: 'Tumia mfano 0712345678 au 255712345678' });
      return;
    }
    // Duplicate check
    const dup = openProject.contacts.find(
      c => normalizePhone(c.phone) === normalizePhone(formContactPhone) && c.id !== editingContactId
    );
    if (dup) {
      addToast({ type: 'error', title: 'Namba imerudiwa', description: `${dup.name} ana namba hii tayari.` });
      return;
    }

    if (editingContactId) {
      // TODO Phase 2: PUT /api/projects/:id/contacts/:cid
      setProjects(prev =>
        prev.map(p =>
          p.id === openProject.id
            ? {
                ...p,
                contacts: p.contacts.map(c =>
                  c.id === editingContactId
                    ? {
                        ...c,
                        name: formContactName.trim(),
                        phone: formContactPhone.trim(),
                        notes: formContactNotes.trim() || undefined,
                      }
                    : c
                ),
                updatedAt: new Date().toISOString(),
              }
            : p
        )
      );
      addToast({ type: 'success', title: 'Contact updated' });
    } else {
      // TODO Phase 2: POST /api/projects/:id/contacts
      const newContact: ProjectContact = {
        id: genId('ct'),
        name: formContactName.trim(),
        phone: formContactPhone.trim(),
        notes: formContactNotes.trim() || undefined,
        createdAt: new Date().toISOString(),
      };
      setProjects(prev =>
        prev.map(p =>
          p.id === openProject.id
            ? { ...p, contacts: [...p.contacts, newContact], updatedAt: new Date().toISOString() }
            : p
        )
      );
      addToast({ type: 'success', title: 'Contact added' });
    }
    resetContactForm();
  };

  const handleDeleteContact = () => {
    if (!openProject || !deletingContactId) return;
    // TODO Phase 2: DELETE /api/projects/:id/contacts/:cid
    setProjects(prev =>
      prev.map(p =>
        p.id === openProject.id
          ? { ...p, contacts: p.contacts.filter(c => c.id !== deletingContactId), updatedAt: new Date().toISOString() }
          : p
      )
    );
    setDeletingContactId(null);
    addToast({ type: 'info', title: 'Contact removed' });
  };

  // ─────────────────────────────────────────────────────────
  // EXPORT contacts (CSV / PDF)
  // ─────────────────────────────────────────────────────────
  const handleExportCSV = () => {
    if (!openProject) return;
    const rows = [
      ['Name', 'Phone', 'Notes'],
      ...openProject.contacts.map(c => [c.name, c.phone, c.notes || '']),
    ];
    const csv = rows.map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${openProject.name.replace(/\s+/g, '_')}_contacts.csv`;
    a.click();
    URL.revokeObjectURL(url);
    addToast({ type: 'success', title: 'CSV imepakuliwa' });
  };

  const handleExportPDF = () => {
    if (!openProject) return;
    const w = window.open('', '_blank');
    if (!w) {
      addToast({ type: 'error', title: 'Popup imezuiwa. Ruhusu popups.' });
      return;
    }
    const rows = openProject.contacts
      .map(
        (c, i) =>
          `<tr><td style="padding:6px;border-bottom:1px solid #ddd">${i + 1}</td><td style="padding:6px;border-bottom:1px solid #ddd">${c.name}</td><td style="padding:6px;border-bottom:1px solid #ddd">${formatPhoneDisplay(c.phone)}</td><td style="padding:6px;border-bottom:1px solid #ddd">${c.notes || ''}</td></tr>`
      )
      .join('');
    w.document.write(`
      <html><head><title>${openProject.name}</title></head>
      <body style="font-family:Arial;padding:20px">
        <h2>${openProject.name}</h2>
        <p>Contacts: ${openProject.contacts.length}</p>
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead><tr style="background:#eee"><th style="padding:8px;text-align:left">#</th><th style="padding:8px;text-align:left">Name</th><th style="padding:8px;text-align:left">Phone</th><th style="padding:8px;text-align:left">Notes</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </body></html>
    `);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 500);
    addToast({ type: 'success', title: 'PDF tayari kuchapishwa' });
  };

  // ─────────────────────────────────────────────────────────
  // MESSAGE TEMPLATE CRUD
  // ─────────────────────────────────────────────────────────
  const openCreateTemplate = () => {
    setEditingTemplate(null);
    setFormTemplateTitle('');
    setFormTemplateBody('');
    setFormTemplateSender(BEEM_SENDERS[0]);
    setIsTemplateModalOpen(true);
  };

  const openEditTemplate = (t: MessageTemplate) => {
    setEditingTemplate(t);
    setFormTemplateTitle(t.title);
    setFormTemplateBody(t.body);
    setFormTemplateSender(t.sender);
    setIsTemplateModalOpen(true);
  };

  const handleSaveTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    if (!formTemplateTitle.trim() || !formTemplateBody.trim()) {
      addToast({ type: 'error', title: 'Weka title na body' });
      return;
    }
    if (editingTemplate) {
      // TODO Phase 2: PUT /api/message-templates/:id
      setTemplates(prev =>
        prev.map(t =>
          t.id === editingTemplate.id
            ? { ...t, title: formTemplateTitle.trim(), body: formTemplateBody.trim(), sender: formTemplateSender, updatedAt: new Date().toISOString() }
            : t
        )
      );
      addToast({ type: 'success', title: 'Message updated' });
    } else {
      // TODO Phase 2: POST /api/message-templates
      const newT: MessageTemplate = {
        id: genId('tpl'),
        title: formTemplateTitle.trim(),
        body: formTemplateBody.trim(),
        sender: formTemplateSender,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: currentUser.id,
      };
      setTemplates(prev => [newT, ...prev]);
      addToast({ type: 'success', title: 'Message saved' });
    }
    setIsTemplateModalOpen(false);
  };

  const handleDeleteTemplate = () => {
    if (!deletingTemplateId) return;
    // TODO Phase 2: DELETE /api/message-templates/:id
    setTemplates(prev => prev.filter(t => t.id !== deletingTemplateId));
    setDeletingTemplateId(null);
    addToast({ type: 'info', title: 'Message deleted' });
  };

  const handleReuseTemplate = (t: MessageTemplate) => {
    setScheduleSender(t.sender);
    setScheduleBody(t.body);
    setSaveTemplateTitle(t.title);
    setActiveTab('schedule');
    addToast({ type: 'info', title: 'Template copied to composer' });
  };

  // ─────────────────────────────────────────────────────────
  // SCHEDULE
  // ─────────────────────────────────────────────────────────
  const minScheduleISO = useMemo(() => {
    const d = new Date(now + 60 * 1000); // 1 min buffer
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }, [now]);

  const selectedProjectForSchedule = useMemo(
    () => projects.find(p => p.id === scheduleProjectId) || null,
    [projects, scheduleProjectId]
  );

  const handleScheduleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    if (!selectedProjectForSchedule) {
      addToast({ type: 'error', title: 'Chagua project' });
      return;
    }
    if (selectedProjectForSchedule.contacts.length === 0) {
      addToast({ type: 'error', title: 'Project haina contacts', description: 'Ongeza watu kwenye project kwanza.' });
      return;
    }
    if (!scheduleBody.trim()) {
      addToast({ type: 'error', title: 'Andika ujumbe' });
      return;
    }
    if (!scheduleAt) {
      addToast({ type: 'error', title: 'Chagua tarehe na saa' });
      return;
    }
    const schedTime = new Date(scheduleAt).getTime();
    if (schedTime < now + 60 * 1000) {
      addToast({ type: 'error', title: 'Muda mdogo mno', description: 'Chagua angalau dakika 1 mbele.' });
      return;
    }

    if (saveAsTemplate && saveTemplateTitle.trim()) {
      // TODO Phase 2: POST /api/message-templates
      const newT: MessageTemplate = {
        id: genId('tpl'),
        title: saveTemplateTitle.trim(),
        body: scheduleBody.trim(),
        sender: scheduleSender,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: currentUser.id,
      };
      setTemplates(prev => [newT, ...prev]);
    }

    // TODO Phase 2: POST /api/scheduled-messages
    const newScheduled: ScheduledMessage = {
      id: genId('sch'),
      projectId: selectedProjectForSchedule.id,
      projectName: selectedProjectForSchedule.name,
      sender: scheduleSender,
      body: scheduleBody.trim(),
      scheduledAt: new Date(scheduleAt).toISOString(),
      status: 'SCHEDULED',
      stats: { total: selectedProjectForSchedule.contacts.length, sent: 0, failed: 0 },
      createdAt: new Date().toISOString(),
      createdBy: currentUser.id,
    };
    setScheduled(prev => [newScheduled, ...prev]);

    addToast({
      type: 'success',
      title: 'Ujumbe umeandaliwa',
      description: `${selectedProjectForSchedule.contacts.length} watu watapokea ujumbe kwa muda uliowekwa.`,
    });

    // Reset form
    setScheduleBody('');
    setScheduleAt('');
    setSaveAsTemplate(false);
    setSaveTemplateTitle('');
  };

  const handleCancelSchedule = (id: string) => {
    // TODO Phase 2: DELETE /api/scheduled-messages/:id
    setScheduled(prev => prev.map(s => (s.id === id ? { ...s, status: 'CANCELLED' as ScheduledMessageStatus } : s)));
    addToast({ type: 'info', title: 'Schedule cancelled' });
  };

  const handleRetryFailed = (id: string) => {
    // TODO Phase 2: POST /api/scheduled-messages/:id/run
    addToast({
      type: 'info',
      title: 'Retry queued',
      description: 'Failed recipients will be retried — Phase 2 will dispatch via /api/send-bulk-sms.',
    });
  };

  // ─────────────────────────────────────────────────────────
  // RENDER HELPERS
  // ─────────────────────────────────────────────────────────
  const renderCountdown = (isoDate: string) => {
    const diff = new Date(isoDate).getTime() - now;
    if (diff <= 0) return 'Due now';
    const sec = Math.floor(diff / 1000);
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  };

  const statusBadge = (status: ScheduledMessageStatus) => {
    const base = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border';
    switch (status) {
      case 'SCHEDULED': return <span className={`${base} bg-blue-500/10 text-blue-300 border-blue-500/30`}><Clock className="w-3 h-3" /> Scheduled</span>;
      case 'SENT':      return <span className={`${base} bg-emerald-500/10 text-emerald-300 border-emerald-500/30`}><CheckCircle2 className="w-3 h-3" /> Sent</span>;
      case 'PARTIAL':   return <span className={`${base} bg-amber-500/10 text-amber-300 border-amber-500/30`}><AlertTriangle className="w-3 h-3" /> Partial</span>;
      case 'FAILED':    return <span className={`${base} bg-rose-500/10 text-rose-300 border-rose-500/30`}><X className="w-3 h-3" /> Failed</span>;
      case 'CANCELLED': return <span className={`${base} bg-slate-700 text-slate-300 border-slate-600`}><Ban className="w-3 h-3" /> Cancelled</span>;
    }
  };

  // ─────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────
  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="p-4 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-blue-500/10 text-blue-400 border border-blue-500/20">
            <FolderKanban className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-white">Projects & Broadcast</h1>
            <p className="text-xs text-slate-400">Manage projects, contacts, and scheduled SMS broadcasts</p>
          </div>
        </div>

        {activeTab === 'projects' && (
          <button onClick={openCreateProject}
            className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition">
            <Plus className="w-4 h-4" /> New Project
          </button>
        )}
        {activeTab === 'messages' && (
          <button onClick={openCreateTemplate}
            className="px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition">
            <Plus className="w-4 h-4" /> New Message
          </button>
        )}
      </header>

      {/* Tabs */}
      <div className="px-4 pt-4 shrink-0">
        <div className="flex items-center gap-1.5 p-1 bg-slate-900 rounded-lg border border-slate-800 text-xs w-fit">
          <button
            onClick={() => setActiveTab('projects')}
            className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition ${
              activeTab === 'projects' ? 'bg-slate-800 text-white shadow-xs' : 'text-slate-400 hover:text-white'
            }`}
          >
            <FolderKanban className="w-3.5 h-3.5" /> Projects ({projects.length})
          </button>
          <button
            onClick={() => setActiveTab('messages')}
            className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition ${
              activeTab === 'messages' ? 'bg-violet-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" /> Messages ({templates.length})
          </button>
          <button
            onClick={() => setActiveTab('schedule')}
            className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition ${
              activeTab === 'schedule' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Send className="w-3.5 h-3.5" /> Schedule Send ({scheduled.filter(s => s.status === 'SCHEDULED').length})
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">

        {/* ═══════════════════════════════════════════════
            PROJECTS TAB
        ═══════════════════════════════════════════════ */}
        {activeTab === 'projects' && (
          <>
            {/* Search */}
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search projects, contacts, phones..."
                value={projectSearch}
                onChange={e => setProjectSearch(e.target.value)}
                className="w-full bg-slate-900 text-xs text-white pl-9 pr-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
              />
              {projectSearch && (
                <button onClick={() => setProjectSearch('')} className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {filteredProjects.length === 0 ? (
              <div className="py-16 text-center text-slate-500 border border-dashed border-slate-800 rounded-2xl">
                <FolderKanban className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <div className="font-medium text-slate-400 text-sm">Hakuna projects bado</div>
                <div className="text-xs text-slate-600 mt-1">Bonyeza "New Project" kuanza.</div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredProjects.map(p => {
                  const c = COLOR_MAP[p.color];
                  return (
                    <div
                      key={p.id}
                      className={`group relative bg-slate-900 border ${c.border} rounded-2xl p-4 hover:bg-slate-900/70 transition cursor-pointer`}
                      onClick={() => setOpenProjectDetailId(p.id)}
                    >
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className={`p-2 rounded-lg ${c.bg} ${c.text} border ${c.border}`}>
                          <FolderKanban className="w-4 h-4" />
                        </div>
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition"
                          onClick={e => e.stopPropagation()}>
                          <button
                            onClick={() => openEditProject(p)}
                            className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                            title="Edit"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => setDeletingProjectId(p.id)}
                            className="p-1.5 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <h3 className="font-bold text-sm text-white truncate">{p.name}</h3>
                      {p.description && <p className="text-[11px] text-slate-500 mt-0.5 truncate">{p.description}</p>}
                      <div className="flex items-center gap-3 mt-3 pt-3 border-t border-slate-800">
                        <div className="flex items-center gap-1 text-xs text-slate-400">
                          <Users className={`w-3.5 h-3.5 ${c.text}`} />
                          <span className="font-mono font-semibold text-slate-200">{p.contacts.length}</span>
                          <span className="text-slate-500">contacts</span>
                        </div>
                        <div className="flex-1" />
                        <span className="text-[10px] text-slate-600">{formatDateTime(p.updatedAt).slice(0, 10)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* ═══════════════════════════════════════════════
            MESSAGES TAB
        ═══════════════════════════════════════════════ */}
        {activeTab === 'messages' && (
          <>
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search messages..."
                value={templateSearch}
                onChange={e => setTemplateSearch(e.target.value)}
                className="w-full bg-slate-900 text-xs text-white pl-9 pr-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500"
              />
            </div>

            {filteredTemplates.length === 0 ? (
              <div className="py-16 text-center text-slate-500 border border-dashed border-slate-800 rounded-2xl">
                <MessageSquare className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <div className="font-medium text-slate-400 text-sm">Hakuna messages bado</div>
                <div className="text-xs text-slate-600 mt-1">Bonyeza "New Message" kuunda template.</div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredTemplates.map(t => (
                  <div key={t.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="font-bold text-sm text-white truncate">{t.title}</h3>
                        <div className="flex items-center gap-1.5 mt-1">
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-300 border border-blue-500/20 text-[9px] font-semibold">
                            <MessageSquare className="w-2.5 h-2.5" /> {t.sender}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button onClick={() => handleReuseTemplate(t)}
                          className="p-1.5 rounded bg-violet-600 hover:bg-violet-500 text-white" title="Reuse">
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => openEditTemplate(t)}
                          className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300" title="Edit">
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => setDeletingTemplateId(t.id)}
                          className="p-1.5 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white" title="Delete">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-400 line-clamp-3 whitespace-pre-wrap">{t.body}</p>
                    <div className="text-[10px] text-slate-600 pt-2 border-t border-slate-800">
                      {formatDateTime(t.updatedAt)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* ═══════════════════════════════════════════════
            SCHEDULE TAB
        ═══════════════════════════════════════════════ */}
        {activeTab === 'schedule' && (
          <>
            {/* Compose */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <h2 className="font-bold text-sm text-white mb-3 flex items-center gap-2">
                <Zap className="w-4 h-4 text-emerald-400" /> Compose & Schedule
              </h2>
              <form onSubmit={handleScheduleSend} className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Project *</label>
                    <select
                      value={scheduleProjectId}
                      onChange={e => setScheduleProjectId(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">— Select project —</option>
                      {projects.map(p => (
                        <option key={p.id} value={p.id}>{p.name} ({p.contacts.length} contacts)</option>
                      ))}
                    </select>
                    {selectedProjectForSchedule && selectedProjectForSchedule.contacts.length === 0 && (
                      <p className="text-[10px] text-rose-400 mt-1">Project hii haina contacts. Ongeza kwanza.</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Sender *</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {BEEM_SENDERS.map(s => (
                        <button key={s} type="button"
                          onClick={() => setScheduleSender(s)}
                          className={`py-2 px-1 rounded-lg border text-[10px] font-semibold text-center transition ${
                            scheduleSender === s
                              ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                          }`}>
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center justify-between">
                    <span>Message body *</span>
                    <span className="text-[10px] text-slate-500">Use <code className="bg-slate-800 px-1 rounded">{'{name}'}</code> for recipient name</span>
                  </label>
                  <textarea
                    rows={5}
                    value={scheduleBody}
                    onChange={e => setScheduleBody(e.target.value)}
                    placeholder={`Habari {name}, tunakukumbusha mkutano wetu kesho saa 10 asubuhi...`}
                    className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 resize-none font-mono"
                  />
                  {scheduleBody && (
                    <div className="text-[10px] text-slate-500 mt-1">
                      {scheduleBody.length} chars · {selectedProjectForSchedule ? selectedProjectForSchedule.contacts.length : 0} recipients
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Schedule at * <span className="text-slate-500 font-normal">(min +1 min)</span></label>
                    <input
                      type="datetime-local"
                      value={scheduleAt}
                      min={minScheduleISO}
                      onChange={e => setScheduleAt(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center gap-2">
                      <input type="checkbox" checked={saveAsTemplate} onChange={e => setSaveAsTemplate(e.target.checked)} />
                      Save as template
                    </label>
                    {saveAsTemplate && (
                      <input
                        type="text"
                        value={saveTemplateTitle}
                        onChange={e => setSaveTemplateTitle(e.target.value)}
                        placeholder="Template title"
                        className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500"
                      />
                    )}
                  </div>
                </div>

                <div className="flex justify-end">
                  <button type="submit"
                    className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow flex items-center gap-2">
                    <Send className="w-4 h-4" /> Schedule Send
                  </button>
                </div>
              </form>
            </div>

            {/* Scheduled list */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-slate-800 flex items-center justify-between gap-2">
                <h2 className="font-bold text-sm text-white flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-blue-400" /> Scheduled Messages
                </h2>
                <select
                  value={scheduleStatusFilter}
                  onChange={e => setScheduleStatusFilter(e.target.value as any)}
                  className="bg-slate-950 text-xs text-white px-2.5 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
                >
                  <option value="ALL">All statuses</option>
                  <option value="SCHEDULED">Scheduled</option>
                  <option value="SENT">Sent</option>
                  <option value="PARTIAL">Partial</option>
                  <option value="FAILED">Failed</option>
                  <option value="CANCELLED">Cancelled</option>
                </select>
              </div>

              {filteredScheduled.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  <Clock className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <div className="text-xs">No scheduled messages</div>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/60">
                  {filteredScheduled.map(sm => (
                    <div key={sm.id} className="p-4 hover:bg-slate-950/30">
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            {statusBadge(sm.status)}
                            <span className="font-semibold text-xs text-white truncate">{sm.projectName}</span>
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-300 border border-blue-500/20 text-[9px] font-semibold">
                              {sm.sender}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-1 line-clamp-2 whitespace-pre-wrap">{sm.body}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[10px] text-slate-500">{formatDateTime(sm.scheduledAt)}</div>
                          {sm.status === 'SCHEDULED' && (
                            <div className="text-[10px] text-blue-300 font-mono mt-0.5">
                              ⏱ {renderCountdown(sm.scheduledAt)}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-slate-800/60">
                        <div className="flex items-center gap-3 text-[10px] text-slate-500">
                          <span><Users className="w-3 h-3 inline" /> {sm.stats.total}</span>
                          {sm.stats.sent > 0 && <span className="text-emerald-400"><CheckCircle2 className="w-3 h-3 inline" /> {sm.stats.sent}</span>}
                          {sm.stats.failed > 0 && <span className="text-rose-400"><AlertTriangle className="w-3 h-3 inline" /> {sm.stats.failed}</span>}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {sm.status === 'SCHEDULED' && (
                            <button onClick={() => handleCancelSchedule(sm.id)}
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1">
                              <Ban className="w-3 h-3" /> Cancel
                            </button>
                          )}
                          {(sm.status === 'PARTIAL' || sm.status === 'FAILED') && (
                            <button onClick={() => handleRetryFailed(sm.id)}
                              className="px-2 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-semibold flex items-center gap-1">
                              <RefreshCw className="w-3 h-3" /> Retry failed
                            </button>
                          )}
                          {sm.results && sm.results.length > 0 && (
                            <button
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold flex items-center gap-1"
                              title="View results"
                              onClick={() => {
                                const failed = sm.results!.filter(r => !r.success);
                                addToast({
                                  type: failed.length ? 'info' : 'success',
                                  title: `${sm.stats.sent} sent, ${sm.stats.failed} failed`,
                                  description: failed.length ? `Failed: ${failed.map(f => f.name).slice(0, 3).join(', ')}${failed.length > 3 ? '...' : ''}` : 'All delivered.',
                                });
                              }}
                            >
                              <History className="w-3 h-3" /> Results
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* ═══════════════════════════════════════════════
          MODAL: PROJECT CREATE / EDIT
      ═══════════════════════════════════════════════ */}
      {isProjectModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <FolderKanban className="w-4 h-4 text-blue-400" />
                {editingProject ? 'Edit Project' : 'New Project'}
              </h3>
              <button onClick={() => setIsProjectModalOpen(false)} className="text-slate-400 hover:text-white p-1 rounded">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveProject} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Project name *</label>
                <input type="text" required value={formProjectName} onChange={e => setFormProjectName(e.target.value)}
                  placeholder="Mfano: Wateja wa Duka, Wanachama wa Saccos..."
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Description</label>
                <input type="text" value={formProjectDesc} onChange={e => setFormProjectDesc(e.target.value)}
                  placeholder="Optional"
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center gap-1">
                  <Palette className="w-3 h-3" /> Color
                </label>
                <div className="flex items-center gap-2">
                  {PROJECT_COLORS.map(color => {
                    const c = COLOR_MAP[color];
                    return (
                      <button key={color} type="button" onClick={() => setFormProjectColor(color)}
                        className={`w-8 h-8 rounded-lg ${c.solid} ${formProjectColor === color ? 'ring-2 ring-offset-2 ring-offset-slate-900 ' + c.ring : 'opacity-60 hover:opacity-100'} transition`}
                        title={color}
                      />
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button type="button" onClick={() => setIsProjectModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                  Cancel
                </button>
                <button type="submit"
                  className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm transition">
                  {editingProject ? 'Save Changes' : 'Create Project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════
          MODAL: PROJECT DETAIL (contacts list)
      ═══════════════════════════════════════════════ */}
      {openProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col">
            <div className={`p-4 border-b flex items-center justify-between ${
              COLOR_MAP[openProject.color].border
            } ${COLOR_MAP[openProject.color].bg}`}>
              <div className="flex items-center gap-2 min-w-0">
                <div className={`p-1.5 rounded-lg bg-black/40 ${COLOR_MAP[openProject.color].text}`}>
                  <FolderKanban className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-sm text-white truncate">{openProject.name}</h3>
                  <p className="text-[10px] text-slate-300">
                    {openProject.contacts.length} contacts
                    {openProject.description && ` · ${openProject.description}`}
                  </p>
                </div>
              </div>
              <button onClick={() => setOpenProjectDetailId(null)} className="text-slate-400 hover:text-white p-1 rounded-lg shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <button onClick={openAddContact}
                  className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5" /> Add Contact
                </button>
                <div className="flex items-center gap-1.5">
                  <button onClick={handleExportCSV}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
                    title="Export as CSV">
                    <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
                  </button>
                  <button onClick={handleExportPDF}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
                    title="Export as PDF">
                    <FileDown className="w-3.5 h-3.5" /> PDF
                  </button>
                </div>
              </div>

              {openProject.contacts.length === 0 ? (
                <div className="py-10 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
                  <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <div className="text-xs">No contacts yet. Click "Add Contact".</div>
                </div>
              ) : (
                <div className="border border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider">
                      <tr>
                        <th className="p-2.5">Name</th>
                        <th className="p-2.5">Phone</th>
                        <th className="p-2.5">Notes</th>
                        <th className="p-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {openProject.contacts.map(c => (
                        <tr key={c.id} className="hover:bg-slate-850/40">
                          <td className="p-2.5 font-semibold text-white">{c.name}</td>
                          <td className="p-2.5 font-mono text-slate-300">{formatPhoneDisplay(c.phone)}</td>
                          <td className="p-2.5 text-slate-500 truncate max-w-[200px]">{c.notes || '—'}</td>
                          <td className="p-2.5 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button onClick={() => openEditContact(c)}
                                className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white">
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button onClick={() => setDeletingContactId(c.id)}
                                className="p-1.5 rounded hover:bg-rose-900/40 text-slate-400 hover:text-rose-400">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Inline contact form */}
              {contactFormOpen && (
                <form onSubmit={handleSaveContact} className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="text-xs font-semibold text-white">
                    {editingContactId ? 'Edit contact' : 'New contact'}
                  </div>
                  <input type="text" required placeholder="Name *" value={formContactName} onChange={e => setFormContactName(e.target.value)}
                    className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500" />
                  <input type="tel" required placeholder="Phone (0712345678 or 255712345678)" value={formContactPhone} onChange={e => setFormContactPhone(e.target.value)}
                    className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 font-mono" />
                  <input type="text" placeholder="Notes (optional)" value={formContactNotes} onChange={e => setFormContactNotes(e.target.value)}
                    className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500" />
                  <div className="flex items-center justify-end gap-2">
                    <button type="button" onClick={resetContactForm}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                      Cancel
                    </button>
                    <button type="submit"
                      className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">
                      {editingContactId ? 'Update' : 'Add'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════
          MODAL: TEMPLATE CREATE / EDIT
      ═══════════════════════════════════════════════ */}
      {isTemplateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-violet-400" />
                {editingTemplate ? 'Edit Message' : 'New Message'}
              </h3>
              <button onClick={() => setIsTemplateModalOpen(false)} className="text-slate-400 hover:text-white p-1 rounded">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveTemplate} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Title *</label>
                <input type="text" required value={formTemplateTitle} onChange={e => setFormTemplateTitle(e.target.value)}
                  placeholder="Mfano: Kumbusho la Mkutano"
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Sender *</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {BEEM_SENDERS.map(s => (
                    <button key={s} type="button" onClick={() => setFormTemplateSender(s)}
                      className={`py-2 px-1 rounded-lg border text-[10px] font-semibold text-center transition ${
                        formTemplateSender === s
                          ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                      }`}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center justify-between">
                  <span>Body *</span>
                  <span className="text-[10px] text-slate-500">Use <code className="bg-slate-800 px-1 rounded">{'{name}'}</code></span>
                </label>
                <textarea rows={6} required value={formTemplateBody} onChange={e => setFormTemplateBody(e.target.value)}
                  placeholder={`Habari {name}, tunakukumbusha...`}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500 resize-none font-mono" />
              </div>
              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button type="button" onClick={() => setIsTemplateModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                  Cancel
                </button>
                <button type="submit"
                  className="px-5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold shadow-sm transition">
                  {editingTemplate ? 'Save Changes' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm delete: project */}
      {deletingProjectId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="p-5">
              <div className="flex items-center gap-2 mb-3 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm text-white">Delete project?</h3>
              </div>
              <p className="text-xs text-slate-300 mb-4">All contacts inside this project will be removed. This cannot be undone.</p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingProjectId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleDeleteProject}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm delete: contact */}
      {deletingContactId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="p-5">
              <div className="flex items-center gap-2 mb-3 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm text-white">Remove contact?</h3>
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingContactId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleDeleteContact}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">
                  Remove
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm delete: template */}
      {deletingTemplateId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="p-5">
              <div className="flex items-center gap-2 mb-3 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm text-white">Delete message template?</h3>
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingTemplateId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleDeleteTemplate}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Projects;
