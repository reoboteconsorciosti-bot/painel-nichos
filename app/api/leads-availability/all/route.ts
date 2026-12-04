import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getAuthenticatedUser } from "@/lib/auth"
import { canViewGlobalLeadCounts } from "@/lib/lead-visibility"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req)
  if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  try {
    const groups = await prisma.lead.groupBy({
      by: ['nicho'],
      where: { blackFridayClaim: { is: null } },
      _count: {
        id: true,
      },
    })

    const result: Record<string, number> = {}

    for (const g of groups) {
      if (!g.nicho) continue
      
      const key = g.nicho.toLowerCase()
      // Normalizing the specialized cases
      if (key.includes("empresas")) {
        result["empresarios"] = (result["empresarios"] || 0) + g._count.id
      } else {
        result[key] = (result[key] || 0) + g._count.id
      }
    }

    // Nichos com pelo menos um lead disponível — vai para TODO mundo (sem os
    // números), para a tela esconder os nichos vazios. A quantidade em si
    // continua só para quem pode ver (canViewGlobalLeadCounts).
    const nonEmpty = Object.keys(result).filter((key) => result[key] > 0)

    if (!(await canViewGlobalLeadCounts(user))) {
      return NextResponse.json({ ok: true, countsVisible: false, nonEmpty })
    }

    return NextResponse.json({ ok: true, countsVisible: true, counts: result, nonEmpty })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ ok: false, error: msg || "failed" }, { status: 500 })
  }
}
