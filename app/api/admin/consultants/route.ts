import { NextResponse } from "next/server"
import { getAuthenticatedUser } from "@/lib/auth"
import { syncCRMConsultants } from "@/lib/crm-members"
import { prisma } from "@/lib/prisma"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Cadastro local de consultor (só o dono). Não cria nada no CRM: o consultor só entra nas listas
// quando existir lá; ao aparecer no CRM com o mesmo nome e equipe, syncCRMConsultants vincula este registro.
export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req)
  if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  if (user.role !== "admin" || !user.isOwner) return NextResponse.json({ ok: false, error: "owner_only" }, { status: 403 })

  const body = (await req.json().catch(() => ({}))) as { name?: unknown; supervisorId?: unknown; monthlyLimit?: unknown }
  const name = String(body.name ?? "").trim().replace(/\s+/g, " ")
  const supervisorId = String(body.supervisorId ?? "").trim()
  const monthlyLimit = Number(body.monthlyLimit ?? 300)
  if (name.length < 2 || name.length > 120 || !supervisorId || !Number.isSafeInteger(monthlyLimit) || monthlyLimit < 1 || monthlyLimit > 10000) {
    return NextResponse.json({ ok: false, error: "invalid_payload" }, { status: 400 })
  }

  try {
    const teams = await syncCRMConsultants(user)
    if (!teams.some((consultant) => consultant.supervisorId === supervisorId)) {
      return NextResponse.json({ ok: false, error: "team_not_found" }, { status: 404 })
    }
    const duplicate = await prisma.consultant.findFirst({ where: { supervisorId, name: { equals: name, mode: "insensitive" } }, select: { id: true } })
    if (duplicate) return NextResponse.json({ ok: false, error: "consultant_exists" }, { status: 409 })

    const consultant = await prisma.consultant.create({ data: { name, supervisorId }, select: { id: true, name: true, supervisorId: true } })
    await prisma.consultantQuota.upsert({
      where: { crmUserId: `local:${consultant.id}` },
      create: { crmUserId: `local:${consultant.id}`, monthlyLimit },
      update: { monthlyLimit },
    })
    return NextResponse.json({ ok: true, consultant: { ...consultant, monthlyLimit, crmLinked: false } }, { status: 201 })
  } catch (error) {
    console.error("[ADMIN_CONSULTANTS] Failed to create", error instanceof Error ? error.message : "unknown")
    return NextResponse.json({ ok: false, error: "failed_to_create_consultant" }, { status: 500 })
  }
}
