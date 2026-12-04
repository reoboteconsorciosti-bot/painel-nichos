"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import { NICHES, type Consultant } from "@/lib/data"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { LocationSelector } from "@/components/location-selector"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ArrowRight, CheckCircle2, Loader2, XCircle, Zap } from "lucide-react"
import { Switch } from "@/components/ui/switch"

type Availability = { total: number | null; available: number | null; used: number | null; countsVisible: boolean; enough: boolean | null; hasAny: boolean | null }
type Quota = { crmUserId: string; used: number; monthlyLimit: number; remaining: number }
interface NicheModalProps {
    isOpen: boolean
    onClose: () => void
    activeNicheId: string | null
    onGenerate: (nicheIds: string[], state: string, city: string, leadCount: number, consultantCrmId: string, consultantName: string, sendToCrm: boolean, crmOwnerId: string | null) => Promise<void>
    onCheckAvailability: (nicheIds: string[], state: string, city: string, quantity?: number | null) => Promise<Availability>
    consultants: Consultant[]
}

export function NicheModal({ isOpen, onClose, activeNicheId, onGenerate, onCheckAvailability, consultants }: NicheModalProps) {
    const [state, setState] = useState("")
    const [city, setCity] = useState("")
    const [quantity, setQuantity] = useState("")
    const [consultantId, setConsultantId] = useState("")
    const [sendToCrm, setSendToCrm] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [availability, setAvailability] = useState<Availability | null>(null)
    const [checking, setChecking] = useState(false)
    const [availabilityError, setAvailabilityError] = useState(false)
    // Quem não vê os números: o servidor responde "tem / não tem" para a quantidade digitada.
    const [hiddenCheck, setHiddenCheck] = useState<{ key: string; enough: boolean | null } | null>(null)
    const [checkingQuantity, setCheckingQuantity] = useState(false)
    // Quanto o consultor escolhido ainda pode receber este mês.
    const [quota, setQuota] = useState<Quota | null>(null)
    const [loadingQuota, setLoadingQuota] = useState(false)
    const checkRef = useRef(onCheckAvailability)
    checkRef.current = onCheckAvailability

    useEffect(() => {
        if (!isOpen) return
        setState("")
        setCity("")
        setQuantity("")
        setConsultantId("")
        setSendToCrm(false)
        setError(null)
    }, [isOpen, activeNicheId])

    useEffect(() => {
        setAvailability(null)
        setAvailabilityError(false)
        if (!isOpen || !state || !activeNicheId) {
            setChecking(false)
            return
        }
        let cancelled = false
        setChecking(true)
        const timer = setTimeout(async () => {
            try {
                const result = await checkRef.current([activeNicheId], state, city)
                if (!cancelled) setAvailability(result)
            } catch {
                if (!cancelled) setAvailabilityError(true)
            } finally {
                if (!cancelled) setChecking(false)
            }
        }, 300)
        return () => { cancelled = true; clearTimeout(timer) }
    }, [isOpen, activeNicheId, state, city])

    const count = Number(quantity)
    const validCount = Number.isSafeInteger(count) && count > 0
    const regionKey = `${activeNicheId}|${state}|${city}`
    const needsServerCheck = !!availability && !availability.countsVisible && availability.hasAny !== false && validCount

    useEffect(() => {
        if (!needsServerCheck || !activeNicheId) {
            setCheckingQuantity(false)
            return
        }
        let cancelled = false
        setCheckingQuantity(true)
        const key = `${regionKey}|${count}`
        const timer = setTimeout(async () => {
            try {
                const result = await checkRef.current([activeNicheId], state, city, count)
                if (!cancelled) setHiddenCheck({ key, enough: result.enough })
            } catch {
                // Sem resposta (enough: null): não trava o botão — o gerar-lista confere de novo ao gerar.
                if (!cancelled) setHiddenCheck({ key, enough: null })
            } finally {
                if (!cancelled) setCheckingQuantity(false)
            }
        }, 350)
        return () => { cancelled = true; clearTimeout(timer) }
    }, [needsServerCheck, regionKey, count, activeNicheId, state, city])

    useEffect(() => {
        setQuota(null)
        if (!isOpen || !consultantId) {
            setLoadingQuota(false)
            return
        }
        const controller = new AbortController()
        setLoadingQuota(true)
        fetch(`/api/consultant-quota?crmUserId=${encodeURIComponent(consultantId)}`, { cache: "no-store", signal: controller.signal })
            .then(res => res.json())
            .then((data: { ok?: boolean; crmUserId?: string; used?: number; monthlyLimit?: number; remaining?: number }) => {
                if (data?.ok && typeof data.remaining === "number" && typeof data.used === "number" && typeof data.monthlyLimit === "number") {
                    setQuota({ crmUserId: consultantId, used: data.used, monthlyLimit: data.monthlyLimit, remaining: data.remaining })
                }
            })
            .catch(() => {})
            .finally(() => { if (!controller.signal.aborted) setLoadingQuota(false) })
        return () => controller.abort()
    }, [isOpen, consultantId])

    const niche = NICHES.find(n => n.id === activeNicheId)
    if (!niche) return null
    const consultant = consultants.find(c => c.crmUserId === consultantId)
    const hiddenAnswered = !!hiddenCheck && hiddenCheck.key === `${regionKey}|${count}`
    const hiddenResult = hiddenAnswered ? hiddenCheck!.enough : null
    const regionEmpty = availability?.hasAny === false || availability?.available === 0
    // "Tem / não tem" para a quantidade digitada: com números, a conta é aqui; sem números, quem responde é o servidor.
    const regionEnough: boolean | null = !availability || !validCount ? null : regionEmpty ? false : availability.countsVisible && availability.available != null ? count <= availability.available : hiddenResult
    const exceedsAvailable = regionEnough === false
    const currentQuota = quota && quota.crmUserId === consultantId ? quota : null
    const exceedsQuota = !!currentQuota && validCount && count > currentQuota.remaining
    const quantityPending = needsServerCheck && (checkingQuantity || !hiddenAnswered)
    const missing = !state ? "Selecione o estado." : !validCount ? "Informe uma quantidade inteira maior que zero." : !consultant ? "Selecione o consultor." : null
    const ready = !missing && !exceedsAvailable && !exceedsQuota && !checking && !quantityPending && !loadingQuota
    const Icon = niche.icon

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (!ready || submitting || !consultant || !activeNicheId) return
        setSubmitting(true)
        setError(null)
        try {
            const current = await checkRef.current([activeNicheId], state, city, count)
            setAvailability(current)
            if (current.enough === false || (current.available !== null && count > current.available)) {
                if (!current.countsVisible && current.enough !== null) setHiddenCheck({ key: `${regionKey}|${count}`, enough: current.enough })
                return
            }
            await onGenerate([activeNicheId], state, city, count, consultantId, consultant.name, sendToCrm, sendToCrm ? consultantId : null)
            onClose()
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : ""
            setError(message.startsWith("no_leads_available") ? "Não há contatos disponíveis nesta região. Escolha outra região." : message === "invalid_payload" ? "Confira a região, a quantidade e o consultor." : message && message !== "failed_to_create_list" ? message : "Não foi possível gerar a lista. Tente novamente.")
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <Dialog open={isOpen} onOpenChange={open => { if (!open && !submitting) onClose() }}>
            <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[520px]" showCloseButton={!submitting} onEscapeKeyDown={e => { if (submitting) e.preventDefault() }} onPointerDownOutside={e => { if (submitting) e.preventDefault() }}>
                <DialogHeader className="shrink-0 border-b border-border p-5 pr-12 text-left">
                    <div className="mb-2 flex items-center gap-2 text-sm text-primary"><Icon className="size-4" />{niche.label}</div>
                    <DialogTitle className="text-xl">Gerar lista</DialogTitle>
                    <DialogDescription>Escolha a região, a quantidade e quem vai receber.</DialogDescription>
                </DialogHeader>
                <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
                    <fieldset disabled={submitting} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5 disabled:opacity-70">
                        <section className="space-y-3" aria-label="Região">
                            <h3 className="text-sm font-semibold">1. Onde buscar?</h3>
                            <LocationSelector selectedState={state} selectedCity={city} onStateChange={value => { setState(value); setCity(""); setError(null) }} onCityChange={value => { setCity(value); setError(null) }} />
                            <p className="text-xs text-muted-foreground">Cidade opcional. Em branco, busca no estado inteiro.</p>
                        </section>
                        <section className="space-y-2">
                            <label htmlFor="list-quantity" className="text-sm font-semibold">2. Quantos contatos?</label>
                            <input id="list-quantity" type="number" inputMode="numeric" min={1} step={1} value={quantity} onChange={e => { setQuantity(e.target.value); setError(null) }} placeholder="Ex.: 50" aria-invalid={exceedsAvailable || (quantity !== "" && !validCount)} aria-describedby="list-availability" className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary" />
                            <div id="list-availability" aria-live="polite" className="space-y-1 text-xs text-muted-foreground">
                                {checking ? <p>Consultando contatos disponíveis...</p> : availability?.countsVisible ? <p><strong className="text-foreground">{availability.available?.toLocaleString("pt-BR") ?? "—"}</strong> contatos disponíveis nesta região.{availability.total != null && availability.total > (availability.available ?? 0) ? <span> Total na região: <strong className="text-foreground">{availability.total.toLocaleString("pt-BR")}</strong>{availability.used ? <>, <strong className="text-foreground">{availability.used.toLocaleString("pt-BR")}</strong> já usados</> : null}.</span> : null}</p> : availabilityError ? <p>Não foi possível consultar agora. Tentaremos ao gerar a lista.</p> : !state ? <p>Selecione o estado para ver a disponibilidade.</p> : null}
                                {!checking && validCount && availability && (
                                    quantityPending ? (
                                        <p className="flex items-center gap-1.5"><Loader2 className="size-3.5 animate-spin" />Conferindo se há {count.toLocaleString("pt-BR")} contatos...</p>
                                    ) : regionEnough === true ? (
                                        <p className="flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="size-3.5 shrink-0" />Tem {count.toLocaleString("pt-BR")} contatos disponíveis nesta região.</p>
                                    ) : regionEnough === false ? (
                                        <p role="alert" className="flex items-center gap-1.5 font-medium text-destructive"><XCircle className="size-3.5 shrink-0" />{regionEmpty ? "Sem contatos disponíveis nesta região. Escolha outra região." : availability.countsVisible && availability.available != null ? `Não tem ${count.toLocaleString("pt-BR")}. Escolha até ${availability.available.toLocaleString("pt-BR")} contatos ou altere a região.` : `Não tem ${count.toLocaleString("pt-BR")} contatos disponíveis nesta região. Diminua a quantidade ou altere a região.`}</p>
                                    ) : null
                                )}
                                {!checking && !validCount && availability && regionEmpty && <p role="alert" className="flex items-center gap-1.5 font-medium text-destructive"><XCircle className="size-3.5 shrink-0" />Sem contatos disponíveis nesta região. Escolha outra região.</p>}
                            </div>
                        </section>
                        <section className="space-y-2">
                            <label htmlFor="list-consultant" className="text-sm font-semibold">3. Para quem?</label>
                            <Select value={consultantId} onValueChange={value => { setConsultantId(value); setError(null) }} disabled={submitting}>
                                <SelectTrigger id="list-consultant" className="h-10 w-full min-w-0 bg-background"><SelectValue placeholder="Selecione quem vai receber" /></SelectTrigger>
                                <SelectContent>{[...consultants].filter(c => c.crmUserId).sort((a, b) => Number(!!b.isSelf) - Number(!!a.isSelf)).map(c => <SelectItem key={c.crmUserId} value={c.crmUserId!}>{c.isSelf ? `${c.name} (para mim)` : c.leaderLabel ? `${c.name} (${c.leaderLabel})` : c.name}</SelectItem>)}</SelectContent>
                            </Select>
                            {consultants.filter(c => c.crmUserId).length === 0 && <p className="text-xs text-muted-foreground">Nenhum consultor disponível na equipe.</p>}
                            {consultant && (
                                <div aria-live="polite" className="text-xs text-muted-foreground">
                                    {loadingQuota ? (
                                        <p className="flex items-center gap-1.5"><Loader2 className="size-3.5 animate-spin" />Consultando o limite do mês...</p>
                                    ) : currentQuota ? (
                                        <>
                                            <p>
                                                {consultant.isSelf ? "Você pode" : `${consultant.name} pode`} receber mais <strong className="text-foreground">{currentQuota.remaining.toLocaleString("pt-BR")}</strong> {currentQuota.remaining === 1 ? "contato" : "contatos"} este mês
                                                <span> (usou {currentQuota.used.toLocaleString("pt-BR")} de {currentQuota.monthlyLimit.toLocaleString("pt-BR")}).</span>
                                            </p>
                                            {exceedsQuota && <p role="alert" className="mt-1 flex items-center gap-1.5 font-medium text-destructive"><XCircle className="size-3.5 shrink-0" />{currentQuota.remaining === 0 ? "Limite do mês atingido para este consultor." : `Passa do limite do mês: escolha até ${currentQuota.remaining.toLocaleString("pt-BR")} contatos.`}</p>}
                                        </>
                                    ) : null}
                                </div>
                            )}
                        </section>
                        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-secondary/20 p-3">
                            <div className="min-w-0 space-y-1">
                                <label htmlFor="list-crm" className="flex cursor-pointer items-center gap-2 text-sm font-semibold"><Zap className="size-4 text-primary" />Enviar ao CRM</label>
                                <p className="text-xs text-muted-foreground">{sendToCrm ? consultant ? `Responsável: ${consultant.name}` : "O consultor escolhido será o responsável no CRM." : "Ative para entregar os contatos no CRM."}</p>
                            </div>
                            <Switch id="list-crm" checked={sendToCrm} onCheckedChange={setSendToCrm} disabled={submitting} />
                        </div>
                    </fieldset>
                    <div className="shrink-0 space-y-2 border-t border-border bg-card p-4">
                        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                        <p id="list-next-step" aria-live="polite" className="text-xs text-muted-foreground">{submitting ? "Aguarde a conclusão para evitar duplicar a lista." : missing ?? (checking || quantityPending || loadingQuota ? "Consultando disponibilidade..." : exceedsAvailable ? "Ajuste a quantidade ou a região." : exceedsQuota ? "Ajuste a quantidade ao limite do mês do consultor." : `${count} contatos para ${consultant?.name}${sendToCrm ? " • Envio ao CRM" : ""}`)}</p>
                        <button type="submit" disabled={!ready || submitting} aria-describedby="list-next-step" className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50">
                            {submitting ? <><Loader2 className="size-4 animate-spin" />{sendToCrm ? "Gerando e enviando..." : "Gerando lista..."}</> : <>{sendToCrm ? "Gerar e enviar ao CRM" : "Gerar lista"}<ArrowRight className="size-4" /></>}
                        </button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
