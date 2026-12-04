import { NextResponse } from "next/server"
import { getAuthenticatedUser } from "@/lib/auth"
import { syncListRecipients } from "@/lib/crm-members"
import { getMonthlyQuotaRows } from "@/lib/consultant-quotas"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Quanto o consultor escolhido ainda pode receber de leads este mês (cota
 * mensal − já usado). Mostrado no "Gerar lista" assim que o consultor é
 * escolhido, para a pessoa saber antes de gerar — o gerar-lista continua
 * sendo quem trava de verdade (consumeConsultantMonthlyQuota).
 *
 * Só para quem pode entregar lista a esse consultor: mesma regra de equipe
 * do gerar-lista (syncListRecipients), e o mesmo índice histórico, para o
 * número bater com o que o gerar-lista vai conferir.
 */
export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req)
  if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })

  const crmUserId = (new URL(req.url).searchParams.get("crmUserId") ?? "").trim()
  if (!crmUserId) return NextResponse.json({ ok: false, error: "invalid_payload" }, { status: 400 })

  try {
    const recipients = await syncListRecipients(user)
    const index = recipients.findIndex((recipient) => recipient.crmUserId === crmUserId)
    if (index < 0) return NextResponse.json({ ok: false, error: "consultant_outside_team" }, { status: 403 })
    const recipient = recipients[index]!
    const legacyIndex = recipient.isSelf || recipient.leaderLabel ? 0 : index + 1

    const rows = await getMonthlyQuotaRows([crmUserId], new Map([[crmUserId, legacyIndex]]))
    const { used, monthlyLimit } = rows.get(crmUserId) ?? { used: 0, monthlyLimit: 300 }
    return NextResponse.json(
      { ok: true, crmUserId, used, monthlyLimit, remaining: Math.max(0, monthlyLimit - used) },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (error) {
    console.error("[CONSULTANT_QUOTA] Failed", error instanceof Error ? error.message : "unknown")
    return NextResponse.json({ ok: false, error: "crm_members_unavailable" }, { status: 502 })
  }
}
