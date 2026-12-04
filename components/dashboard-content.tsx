"use client"

import { useState, useEffect, useMemo } from "react"
import { Search, SlidersHorizontal, LayoutGrid, Check, FileText } from "lucide-react"
import { NICHES } from "@/lib/data"
import type { Consultant } from "@/lib/data"
import { Input } from "@/components/ui/input"
import { NicheCard } from "@/components/niche-card"
import { NicheModal } from "@/components/niche-modal"
import { CrmDeliveryStatus } from "@/components/crm-delivery-status"
import { SuccessDialog } from "@/components/success-dialog"
import { ScheduleTimeline } from "@/components/schedule-timeline"
import { BlackFridayPanel } from "@/components/black-friday-panel"
import { jsPDF } from "jspdf"
import * as XLSX from "xlsx"

export interface ScheduleEntry {
  id: string
  niches: string[]
  state: string
  city: string
  leadCount: number
  consultantName: string
  createdAt: string
  crmWarnings?: string[]
  crmCreatedCount?: number
  crmIgnoredCount?: number
  crmQueuedCount?: number
}

type GeneratedLead = {
  id: number
  name: string | null
  phone: string
  city: string | null
  state: string | null
  company: string | null
  fantasy: string | null
}

const normalizePhoneForWhatsApp = (phone: string | null | undefined): string | null => {
  const digitsOnly = String(phone ?? "").replace(/\D/g, "")
  if (!digitsOnly) return null

  let normalized = digitsOnly
  if (!normalized.startsWith("55")) {
    normalized = `55${normalized}`
  }

  // Minimo esperado: codigo do pais + DDD + numero local.
  if (normalized.length < 12) return null
  return normalized
}

const buildWhatsAppLink = (phone: string | null | undefined): string | null => {
  const normalizedPhone = normalizePhoneForWhatsApp(phone)
  if (!normalizedPhone) return null
  return `https://wa.me/${normalizedPhone}`
}

let memoryAllowedNichesCache: string[] | null = null

function getInitialAllowedNiches(isOwner: boolean): string[] | null {
  if (isOwner) return NICHES.map((n) => n.id)
  if (memoryAllowedNichesCache) return memoryAllowedNichesCache
  if (typeof window !== "undefined") {
    try {
      const stored = sessionStorage.getItem("allowed_niches_cache")
      if (stored) {
        const parsed = JSON.parse(stored)
        if (Array.isArray(parsed)) {
          memoryAllowedNichesCache = parsed
          return parsed
        }
      }
    } catch {}
  }
  return null
}

export interface DashboardContentProps {
  consultants: Consultant[]
  canManageBlackFriday?: boolean
  isOwner?: boolean
}

export function DashboardContent({
  consultants,
  canManageBlackFriday = false,
  isOwner = false,
}: DashboardContentProps) {
  const [activeNicheId, setActiveNicheId] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [showSuccess, setShowSuccess] = useState(false)
  const [showFormatDialog, setShowFormatDialog] = useState(false)
  const [showConfirmDialog, setShowConfirmDialog] = useState(false)
  const [generatePdf, setGeneratePdf] = useState(false)
  const [generateExcel, setGenerateExcel] = useState(false)
  const [schedules, setSchedules] = useState<ScheduleEntry[]>([])
  const [lastCreated, setLastCreated] = useState<ScheduleEntry | null>(null)
  const [generatedLeadsByEntryId, setGeneratedLeadsByEntryId] = useState<Record<string, GeneratedLead[]>>({})
  const [globalCounts, setGlobalCounts] = useState<Record<string, number> | null>(null)
  // Nichos com leads disponíveis (vem para todo mundo, sem os números).
  // undefined = ainda carregando; null = não deu para saber (mostra todos).
  const [nonEmptyNiches, setNonEmptyNiches] = useState<string[] | null | undefined>(undefined)

  // Inicializa imediatamente do cache (em memória ou sessionStorage)
  // Dessa forma, ao trocar de abas ou recarregar, não há 1 milissegundo de "reflexo" de nichos bloqueados
  const [allowedNiches, setAllowedNiches] = useState<string[] | null>(() => getInitialAllowedNiches(isOwner))

  const isNichesLoading = (!isOwner && allowedNiches === null) || nonEmptyNiches === undefined

  useEffect(() => {
    fetch("/api/leads-availability/all")
      .then(res => res.json())
      .then(data => {
        if (data && data.ok && data.countsVisible !== false && data.counts) {
          setGlobalCounts(data.counts)
        }
        setNonEmptyNiches(data && data.ok && Array.isArray(data.nonEmpty) ? data.nonEmpty : null)
      })
      .catch(() => setNonEmptyNiches(null))

    if (!isOwner) {
      fetch("/api/admin/niche-visibility")
        .then(res => res.json())
        .then(data => {
          if (data && data.ok && Array.isArray(data.allowedNiches)) {
            memoryAllowedNichesCache = data.allowedNiches
            setAllowedNiches(data.allowedNiches)
            try {
              sessionStorage.setItem("allowed_niches_cache", JSON.stringify(data.allowedNiches))
            } catch {}
          }
        })
        .catch(() => {})
    }
  }, [isOwner])

  const mapNichoForApi = (nichoId: string, uf: string): string => {
    if (nichoId === "empresarios") {
      return "empresarios"
    }
    return nichoId
  }

  const availableNiches = useMemo(() => {
    // Nicho sem nenhum lead disponível não aparece (só polui a tela). Se a
    // contagem falhar (null), mostra todos em vez de esconder tudo.
    const withData = nonEmptyNiches ? NICHES.filter((n) => nonEmptyNiches.includes(n.id)) : NICHES
    if (isOwner) return withData
    // Para supervisores e outros perfis: NUNCA exibe todos os nichos enquanto carrega!
    if (!allowedNiches) return []
    return withData.filter((n) => allowedNiches.includes(n.id))
  }, [allowedNiches, isOwner, nonEmptyNiches])

  const filteredNiches = availableNiches.filter((niche) =>
    niche.label.toLowerCase().includes(search.toLowerCase()) ||
    niche.description.toLowerCase().includes(search.toLowerCase())
  )

  const handleNicheSelect = (id: string) => {
    setActiveNicheId(id)
  }

  const handleGenerate = async (
    nicheIds: string[],
    state: string,
    city: string,
    leadCount: number,
    consultantCrmId: string,
    consultantName: string,
    sendToCrm: boolean,
    crmOwnerId: string | null,
  ): Promise<void> => {
    const consultantIndex = consultants.findIndex((consultant) => consultant.crmUserId === consultantCrmId)
    const consultorId = consultantIndex + 1
    const quantidade = Math.max(1, leadCount)
    const nichoId = nicheIds[0] ?? ""
    const nicho = mapNichoForApi(nichoId, state)

    if (!consultorId || !consultantCrmId || !nicho || !state) {
      throw new Error("invalid_payload")
    }

    const res = await fetch("/api/gerar-lista", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        consultorId,
        estado: state,
        cidade: city,
        nicho,
        quantidade,
        consultantName,
        consultantCrmId,
        enviarParaCrm: sendToCrm,
        crmOwnerId,
      }),
    })

    const data = (await res.json().catch(() => null)) as unknown
    if (!res.ok) {
      const msg =
        data && typeof data === "object" && "error" in data
          ? String((data as { error?: unknown }).error)
          : "failed_to_create_list"
      throw new Error(msg)
    }

    if (!data || typeof data !== "object" || (data as { ok?: unknown }).ok !== true) {
      throw new Error("failed_to_create_list")
    }

    const leads = (data as { leads?: unknown }).leads
    if (!Array.isArray(leads)) {
      throw new Error("invalid_api_response")
    }
    if (leads.length === 0) {
      throw new Error("no_leads_available")
    }

    const listaIdRaw = (data as { lista?: unknown }).lista
    const listaId =
      listaIdRaw && typeof listaIdRaw === "object" && "id" in listaIdRaw
        ? String((listaIdRaw as { id?: unknown }).id ?? "")
        : ""
    if (!listaId) {
      throw new Error("invalid_api_response")
    }

    const entry: ScheduleEntry = {
      id: listaId,
      niches: nicheIds,
      state,
      city,
      leadCount: leads.length,
      consultantName,
      createdAt: new Date().toISOString(),
      crmWarnings: (data as { crmWarnings?: string[] }).crmWarnings,
      crmCreatedCount: (data as { crmCreatedCount?: number }).crmCreatedCount,
      crmIgnoredCount: (data as { crmIgnoredCount?: number }).crmIgnoredCount,
      crmQueuedCount: (data as { crmQueuedCount?: number }).crmQueuedCount,
    }
    setGeneratedLeadsByEntryId((prev) => ({
      ...prev,
      [entry.id]: leads as GeneratedLead[],
    }))
    setSchedules((prev) => [...prev, entry])
    setLastCreated(entry)
    setShowFormatDialog(true) // Pergunta formato (PDF ou Excel)
  }

  const handleCheckAvailability = async (
    nicheIds: string[],
    state: string,
    city: string,
    quantity: number | null = null,
  ): Promise<{ total: number | null; available: number | null; used: number | null; countsVisible: boolean; enough: boolean | null; hasAny: boolean | null }> => {
    const nichoId = nicheIds[0] ?? ""
    const nicho = mapNichoForApi(nichoId, state)
    if (!nicho || !state) throw new Error("invalid_payload")

    const res = await fetch("/api/leads-availability", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nicho, estado: state, cidade: city, quantidade: quantity }),
    })

    const data = (await res.json().catch(() => null)) as unknown
    if (!res.ok) {
      const msg =
        data && typeof data === "object" && "error" in data
          ? String((data as { error?: unknown }).error)
          : "failed_to_check_availability"
      throw new Error(msg)
    }

    if (!data || typeof data !== "object" || (data as { ok?: unknown }).ok !== true) {
      throw new Error("failed_to_check_availability")
    }

    const countsVisible = (data as { countsVisible?: unknown }).countsVisible !== false
    const enoughRaw = (data as { enough?: unknown }).enough
    const hasAnyRaw = (data as { hasAny?: unknown }).hasAny
    const enough = typeof enoughRaw === "boolean" ? enoughRaw : null
    const hasAny = typeof hasAnyRaw === "boolean" ? hasAnyRaw : null
    if (!countsVisible) return { total: null, available: null, used: null, countsVisible: false, enough, hasAny }
    const total = Number((data as { totalMatching?: unknown }).totalMatching ?? NaN)
    const available = Number((data as { unassignedMatching?: unknown }).unassignedMatching ?? NaN)
    const used = Number((data as { assignedMatching?: unknown }).assignedMatching ?? NaN)
    if (!Number.isFinite(total) || !Number.isFinite(available) || !Number.isFinite(used)) {
      throw new Error("invalid_api_response")
    }

    return { total, available, used, countsVisible: true, enough, hasAny }
  }

  const handleCloseSuccess = () => {
    setShowSuccess(false)
  }

  const handleNewSchedule = () => {
    setShowSuccess(false)
    setActiveNicheId(null)
  }

  const handleCloseFormatDialog = () => {
    setShowFormatDialog(false)
  }

  const handleCloseConfirmDialog = () => {
    setShowConfirmDialog(false)
    setGeneratePdf(false)
    setGenerateExcel(false)
  }

  const handleConfirmGenerate = () => {
    setShowConfirmDialog(false)
    if (lastCreated) {
      if (generatePdf) {
        setShowSuccess(true)
      }
      if (generateExcel) {
        handleCreateExcel(lastCreated)
      }
    }
    setGeneratePdf(false)
    setGenerateExcel(false)
  }

  const handleChoosePdf = () => {
    setGeneratePdf(true)
    setGenerateExcel(false)
    setShowFormatDialog(false)
    setShowConfirmDialog(true)
  }

  const handleChooseExcel = () => {
    setGeneratePdf(false)
    setGenerateExcel(true)
    setShowFormatDialog(false)
    setShowConfirmDialog(true)
  }

  const handleChooseBoth = () => {
    setGeneratePdf(true)
    setGenerateExcel(true)
    setShowFormatDialog(false)
    setShowConfirmDialog(true)
  }

  const handleExportFromTimeline = async (entry: ScheduleEntry, format: "pdf" | "excel") => {
    let leads = generatedLeadsByEntryId[entry.id]

    if (!leads || leads.length === 0) {
      // Buscar da API se não estiver em memória
      try {
        const res = await fetch(`/api/listas/${entry.id}/leads`)
        const data = await res.json()
        if (data.ok && data.leads) {
          leads = data.leads
          setGeneratedLeadsByEntryId(prev => ({ ...prev, [entry.id]: data.leads }))
        } else {
          throw new Error("Falha ao buscar leads")
        }
      } catch (error) {
        console.error("Erro ao buscar leads:", error)
        return
      }
    }

    if (format === "pdf") {
      handleCreatePdf(entry, leads)
    } else {
      handleCreateExcel(entry, leads)
    }
  }

  const handleCreateExcel = (entry: ScheduleEntry, leadsOverride?: GeneratedLead[]) => {
    const leads = leadsOverride || generatedLeadsByEntryId[entry.id] || []
    if (leads.length === 0) {
      throw new Error("no_leads_returned")
    }

    const ufTitle = (entry.state ?? "").trim().toUpperCase().slice(0, 2)
    const cidadeTitle = (entry.city ?? "").trim()
    const title = `${entry.niches.join(" + ").toUpperCase()} - ${cidadeTitle}${cidadeTitle ? " - " : ""}${ufTitle} - ${entry.consultantName.toUpperCase()}`

    // Preparar dados para Excel
    const data = leads.map((lead) => ({
      NOME: lead.name || "",
      TELEFONE: lead.phone || "",
      CIDADE: lead.city || "",
      UF: lead.state || "",
      "RAZAO SOCIAL": lead.company || "",
      WHATSAPP: buildWhatsAppLink(lead.phone) || "",
    }))

    // Criar workbook e worksheet
    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.json_to_sheet(data)

    // Definir larguras das colunas
    const colWidths = [
      { wch: 30 }, // NOME
      { wch: 15 }, // TELEFONE
      { wch: 25 }, // CIDADE
      { wch: 5 },  // UF
      { wch: 35 }, // RAZAO SOCIAL
      { wch: 20 }, // WHATSAPP
    ]
    ws["!cols"] = colWidths

    // Adicionar worksheet ao workbook
    XLSX.utils.book_append_sheet(wb, ws, "Leads")

    // Gerar arquivo
    const fileName = `${title.replace(/[^a-zA-Z0-9\-_]/g, "_")}.xlsx`
    XLSX.writeFile(wb, fileName)
  }

  const handleCreatePdf = (entry: ScheduleEntry, leadsOverride?: GeneratedLead[]) => {
    const leads = leadsOverride || generatedLeadsByEntryId[entry.id] || []
    if (leads.length === 0) {
      throw new Error("no_leads_returned")
    }

    const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" })
    const pageWidth = doc.internal.pageSize.getWidth()
    const pageHeight = doc.internal.pageSize.getHeight()

    const marginX = 30
    const marginTop = 30
    const marginBottom = 30

    const tableX = marginX
    const tableWidth = pageWidth - marginX * 2

    const ufTitle = (entry.state ?? "").trim().toUpperCase().slice(0, 2)
    const cidadeTitle = (entry.city ?? "").trim()
    const title = `${entry.niches.join(" + ").toUpperCase()} - ${cidadeTitle}${cidadeTitle ? " - " : ""}${ufTitle} - ${entry.consultantName.toUpperCase()}`
    doc.setFontSize(12)
    const titleWidth = doc.getTextWidth(title)
    doc.text(title, Math.max(marginX, (pageWidth - titleWidth) / 2), marginTop + 10)

    const headerFill = { r: 16, g: 49, b: 95 }
    const rowAltFill = { r: 232, g: 240, b: 251 }
    const border = { r: 20, g: 20, b: 20 }

    const colRatios = {
      razao: 0.34,
      cidade: 0.18,
      uf: 0.06,
      nome: 0.32,
      whats: 0.10,
    }

    const colW = {
      razao: Math.floor(tableWidth * colRatios.razao),
      cidade: Math.floor(tableWidth * colRatios.cidade),
      uf: Math.floor(tableWidth * colRatios.uf),
      nome: Math.floor(tableWidth * colRatios.nome),
      whats: tableWidth -
        (Math.floor(tableWidth * colRatios.razao) +
          Math.floor(tableWidth * colRatios.cidade) +
          Math.floor(tableWidth * colRatios.uf) +
          Math.floor(tableWidth * colRatios.nome)),
    }

    const colX = {
      razao: tableX,
      cidade: tableX + colW.razao,
      uf: tableX + colW.razao + colW.cidade,
      nome: tableX + colW.razao + colW.cidade + colW.uf,
      whats: tableX + colW.razao + colW.cidade + colW.uf + colW.nome,
    }

    const headerH = 20
    const rowH = 18
    const cellPadX = 4
    const maxRowsPerPdf = 2000

    const truncate = (text: string, maxWidth: number): string => {
      const t = (text ?? "").trim()
      if (!t) return ""
      if (doc.getTextWidth(t) <= maxWidth) return t
      const ell = "..."
      const ellW = doc.getTextWidth(ell)
      let lo = 0
      let hi = t.length
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        const s = t.slice(0, mid)
        if (doc.getTextWidth(s) + ellW <= maxWidth) lo = mid
        else hi = mid - 1
      }
      return t.slice(0, Math.max(0, lo)) + ell
    }

    const drawHeader = (y: number) => {
      doc.setDrawColor(border.r, border.g, border.b)
      doc.setFillColor(headerFill.r, headerFill.g, headerFill.b)
      doc.rect(tableX, y, tableWidth, headerH, "F")

      doc.setTextColor(255, 255, 255)
      doc.setFontSize(10)
      const yText = y + 14
      doc.text("Razao", colX.razao + cellPadX, yText)
      doc.text("Cidade", colX.cidade + cellPadX, yText)
      doc.text("UF", colX.uf + cellPadX, yText)
      doc.text("NOME", colX.nome + cellPadX, yText)
      doc.text("Whats", colX.whats + cellPadX, yText)

      doc.setTextColor(0, 0, 0)

      doc.rect(tableX, y, tableWidth, headerH)
      doc.rect(colX.cidade, y, colW.cidade, headerH)
      doc.rect(colX.uf, y, colW.uf, headerH)
      doc.rect(colX.nome, y, colW.nome, headerH)
      doc.rect(colX.whats, y, colW.whats, headerH)
    }

    let y = marginTop + 25
    drawHeader(y)
    y += headerH

    doc.setFontSize(9)
    const limited = leads.slice(0, maxRowsPerPdf)
    for (let idx = 0; idx < limited.length; idx++) {
      const l = limited[idx]!
      const razao = (l.company ?? l.fantasy ?? "").trim()
      const cidade = (l.city ?? "").trim()
      const uf = (l.state ?? "").trim()
      const nome = (l.name ?? "").trim()
      const whats = String(l.phone ?? "").trim()
      const whatsappNumber = normalizePhoneForWhatsApp(l.phone)
      const whatsappLink = buildWhatsAppLink(l.phone)

      if (y + rowH > pageHeight - marginBottom) {
        doc.addPage()
        y = marginTop
        drawHeader(y)
        y += headerH
      }

      if (idx % 2 === 1) {
        doc.setFillColor(rowAltFill.r, rowAltFill.g, rowAltFill.b)
        doc.rect(tableX, y, tableWidth, rowH, "F")
      }

      doc.setDrawColor(border.r, border.g, border.b)
      doc.rect(tableX, y, tableWidth, rowH)
      doc.rect(colX.cidade, y, colW.cidade, rowH)
      doc.rect(colX.uf, y, colW.uf, rowH)
      doc.rect(colX.nome, y, colW.nome, rowH)
      doc.rect(colX.whats, y, colW.whats, rowH)

      const yText = y + 13
      doc.text(truncate(razao, colW.razao - cellPadX * 2), colX.razao + cellPadX, yText)
      doc.text(truncate(cidade, colW.cidade - cellPadX * 2), colX.cidade + cellPadX, yText)
      doc.text(truncate(uf, colW.uf - cellPadX * 2), colX.uf + cellPadX, yText)
      doc.text(truncate(nome || razao || "(sem nome)", colW.nome - cellPadX * 2), colX.nome + cellPadX, yText)
      const whatsLabel = truncate(whatsappNumber ?? whats, colW.whats - cellPadX * 2)
      if (whatsappLink) {
        doc.setTextColor(0, 102, 204)
        doc.textWithLink(whatsLabel, colX.whats + cellPadX, yText, { url: whatsappLink })
        doc.setTextColor(0, 0, 0)
      } else {
        doc.text(whatsLabel, colX.whats + cellPadX, yText)
      }

      y += rowH
    }

    doc.save(`lista-${entry.id}.pdf`)
  }

  const handleDeleteSchedule = (id: string) => {
    setSchedules((prev) => prev.filter((s) => s.id !== id))
  }

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <CrmDeliveryStatus />
      {/* Stats Bar */}
      <div className="mb-8 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2.5">
          <LayoutGrid className="size-4 text-primary" />
          <span className="text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">
              {isNichesLoading ? "—" : availableNiches.length}
            </span>{" "}
            nichos disponíveis
          </span>
        </div>
      </div>

      {/* Timeline de agendamentos */}
      {schedules.length > 0 && (
        <ScheduleTimeline 
          schedules={schedules} 
          onDelete={handleDeleteSchedule} 
          onExport={handleExportFromTimeline}
        />
      )}

      {/* Escolha o Nicho */}
      <section className="mb-8">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/20">
            <SlidersHorizontal className="size-4 text-primary" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-foreground">
              De qual nicho você precisa?
            </h2>
            <p className="text-xs text-muted-foreground">
              Escolha um nicho para gerar uma lista de contatos.
            </p>
          </div>
        </div>

        {/* Busca */}
        <div className="relative mb-5 max-w-md">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Buscar nichos..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-10 bg-secondary/50 border-border"
          />
        </div>

        {/* Grid de nichos */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {canManageBlackFriday && <BlackFridayPanel />}
          {isNichesLoading ? (
            // Skeleton suave apenas se for o primeiríssimo carregamento antes do cache
            [...Array(6)].map((_, i) => (
              <div
                key={i}
                className="h-28 rounded-xl border border-border bg-card/40 animate-pulse"
              />
            ))
          ) : (
            filteredNiches.map((niche) => (
              <NicheCard
                key={niche.id}
                niche={niche}
                selected={false}
                isEmpty={globalCounts ? (globalCounts[niche.id] || 0) === 0 : false}
                onSelect={handleNicheSelect}
              />
            ))
          )}
        </div>

        {!isNichesLoading && filteredNiches.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Search className="size-8 text-muted-foreground mb-3" />
            <p className="text-sm text-muted-foreground">
              {search
                ? `Nenhum nicho encontrado para "${search}"`
                : "Nenhum nicho disponível no momento."}
            </p>
          </div>
        )}
      </section>

      {/* Modal de Nicho */}
      <NicheModal
        isOpen={!!activeNicheId}
        onClose={() => setActiveNicheId(null)}
        activeNicheId={activeNicheId}
        onGenerate={handleGenerate}
        onCheckAvailability={handleCheckAvailability}
      consultants={consultants}
      />

      {lastCreated && (
        <SuccessDialog
          open={showSuccess}
          onClose={handleCloseSuccess}
          entry={lastCreated}
          onNewSchedule={handleNewSchedule}
          onCreatePdf={handleCreatePdf}
        />
      )}

      {/* Diálogo para escolher formato (PDF ou Excel) */}
      {lastCreated && (
        <div className={`fixed inset-0 z-50 flex items-center justify-center ${showFormatDialog ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"} transition-opacity`}>
          <div className="absolute inset-0 bg-black/60" onClick={handleCloseFormatDialog} />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-border bg-background p-6 shadow-2xl">
            <div className="mb-6 text-center">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-primary/20">
                <Check className="size-8 text-primary" />
              </div>
              <h2 className="text-xl font-semibold text-foreground">Lista criada!</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Escolha o formato para exportar seus leads
              </p>
            </div>

            <div className="grid grid-cols-3 gap-3 mb-4">
              <button
                onClick={handleChoosePdf}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-border bg-secondary/30 p-4 transition-all hover:border-primary/50 hover:bg-primary/10"
              >
                <FileText className="size-8 text-primary" />
                <div className="text-center">
                  <p className="font-semibold text-foreground text-sm">PDF</p>
                </div>
              </button>

              <button
                onClick={handleChooseExcel}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-border bg-secondary/30 p-4 transition-all hover:border-emerald-500/50 hover:bg-emerald-500/10"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded bg-emerald-500 text-white font-bold text-xs">XLS</div>
                <div className="text-center">
                  <p className="font-semibold text-foreground text-sm">Excel</p>
                </div>
              </button>

              <button
                onClick={handleChooseBoth}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-border bg-secondary/30 p-4 transition-all hover:border-purple-500/50 hover:bg-purple-500/10"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded bg-gradient-to-br from-primary to-emerald-500 text-white font-bold text-xs">
                  <FileText className="size-4" />
                </div>
                <div className="text-center">
                  <p className="font-semibold text-foreground text-sm">Ambos</p>
                </div>
              </button>
            </div>

            <button
              onClick={handleCloseFormatDialog}
              className="w-full rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Diálogo de confirmação para gerar arquivo */}
      {lastCreated && (
        <div className={`fixed inset-0 z-50 flex items-center justify-center ${showConfirmDialog ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"} transition-opacity`}>
          <div className="absolute inset-0 bg-black/60" onClick={handleCloseConfirmDialog} />
          <div className="relative z-10 w-full max-w-sm rounded-2xl border border-border bg-background p-6 shadow-2xl">
            <div className="mb-6 text-center">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-primary/20">
                <Check className="size-7 text-primary" />
              </div>
              <h2 className="text-lg font-semibold text-foreground">
                Gerar arquivos
              </h2>
              <p className="text-sm text-muted-foreground mt-2">
                Selecione quais formatos deseja gerar com {lastCreated.leadCount} leads:
              </p>
            </div>

            <div className="space-y-3 mb-6">
              <label className="flex items-center gap-3 p-3 rounded-lg border border-border bg-secondary/20 cursor-pointer hover:bg-secondary/30 transition-colors">
                <input
                  type="checkbox"
                  checked={generatePdf}
                  onChange={(e) => setGeneratePdf(e.target.checked)}
                  className="w-5 h-5 rounded border-border text-primary focus:ring-primary"
                />
                <FileText className="size-5 text-primary" />
                <span className="text-sm font-medium text-foreground">PDF</span>
              </label>

              <label className="flex items-center gap-3 p-3 rounded-lg border border-border bg-secondary/20 cursor-pointer hover:bg-secondary/30 transition-colors">
                <input
                  type="checkbox"
                  checked={generateExcel}
                  onChange={(e) => setGenerateExcel(e.target.checked)}
                  className="w-5 h-5 rounded border-border text-emerald-500 focus:ring-emerald-500"
                />
                <div className="flex h-5 w-5 items-center justify-center rounded bg-emerald-500 text-white font-bold text-xs">XLS</div>
                <span className="text-sm font-medium text-foreground">Excel</span>
              </label>
            </div>

            <div className="flex gap-3">
              <button
                onClick={handleCloseConfirmDialog}
                className="flex-1 rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-secondary"
              >
                Cancelar
              </button>
              <button
                onClick={handleConfirmGenerate}
                disabled={!generatePdf && !generateExcel}
                className="flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold text-white bg-primary transition-all hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Gerar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
