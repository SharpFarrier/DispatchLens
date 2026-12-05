import { createClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'

// Lazily create the admin client at request time (env vars aren't available at
// module-eval during build-time page-data collection).
function getAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

// GET: fetch user's own access record (called on login)
export async function GET() {
  const adminClient = getAdminClient()
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const email = user.email!

  // Check if record exists
  const { data: existing } = await adminClient
    .from('dispatch_user_access')
    .select('*')
    .eq('email', email)
    .single()

  if (existing) {
    // Update user_id if not set
    if (!existing.user_id) {
      await adminClient.from('dispatch_user_access').update({ user_id: user.id }).eq('email', email)
    }
    return NextResponse.json(existing)
  }

  // First time — create pending record
  const { data: newRecord } = await adminClient
    .from('dispatch_user_access')
    .insert({ email, user_id: user.id, status: 'pending' })
    .select()
    .single()

  return NextResponse.json(newRecord)
}

// PATCH: update user access (owner only)
export async function PATCH(request: Request) {
  const supabase = await createServerClient()
  const adminClient = getAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Verify caller is owner
  const { data: callerAccess } = await adminClient
    .from('dispatch_user_access')
    .select('can_users, status')
    .eq('email', user.email!)
    .single()

  if (!callerAccess?.can_users || callerAccess.status !== 'approved') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await request.json()
  const { email, status, can_import, can_plan, can_review, can_picklist, can_eod, can_eod_reconcile, can_dispatched, can_returns, can_allorders, can_calllens, can_users, can_handling, can_reports, can_delays, can_recon, can_otdr, can_returns_test, can_owner,
    can_wh_stock, can_wh_coating, can_wh_coating_orders, can_wh_picking, can_wh_inventory, can_wh_barcodes,
    can_wh_pack_generate, can_wh_pack_scan, can_wh_pack_inventory, can_wh_pack_rto, can_wh_pack_units, can_wh_pack_stockin, can_wh_pack_pick, can_wh_pack_columns, can_wh_pack_fba, can_wh_pack_treatment, can_wh_pack_lifecycle, can_wh_pack_map, can_wh_manage_columns } = body

  // can_warehouse is a derived roll-up: true if ANY warehouse sub-permission is on.
  // Kept in sync here so a gate checking the top-level flag never locks out a user
  // who legitimately has granular warehouse access.
  const can_warehouse = !!(
    can_wh_stock || can_wh_coating || can_wh_coating_orders || can_wh_picking || can_wh_inventory || can_wh_barcodes ||
    can_wh_pack_generate || can_wh_pack_scan || can_wh_pack_inventory || can_wh_pack_rto || can_wh_pack_units || can_wh_pack_stockin || can_wh_pack_pick || can_wh_pack_columns || can_wh_pack_fba || can_wh_pack_treatment || can_wh_pack_lifecycle || can_wh_pack_map || can_wh_manage_columns
  )

  const { data, error } = await adminClient
    .from('dispatch_user_access')
    .update({
      status,
      can_warehouse,
      can_import: can_import ?? false,
      can_plan: can_plan ?? false,
      can_review: can_review ?? false,
      can_picklist: can_picklist ?? false,
      can_eod: can_eod ?? false,
      can_eod_reconcile: can_eod_reconcile ?? false,
      can_dispatched: can_dispatched ?? false,
      can_returns: can_returns ?? false,
      can_allorders: can_allorders ?? false,
      can_calllens: can_calllens ?? false,
      can_users: can_users ?? false,
      can_handling: can_handling ?? false,
      can_reports: can_reports ?? false,
      can_delays: can_delays ?? false,
      can_recon: can_recon ?? false,
      can_otdr: can_otdr ?? false,
      can_returns_test: can_returns_test ?? false,
      can_owner: can_owner ?? false,
      can_wh_stock: can_wh_stock ?? false,
      can_wh_coating: can_wh_coating ?? false,
      can_wh_coating_orders: can_wh_coating_orders ?? false,
      can_wh_picking: can_wh_picking ?? false,
      can_wh_inventory: can_wh_inventory ?? false,
      can_wh_barcodes: can_wh_barcodes ?? false,
      can_wh_pack_generate: can_wh_pack_generate ?? false,
      can_wh_pack_scan: can_wh_pack_scan ?? false,
      can_wh_pack_inventory: can_wh_pack_inventory ?? false,
      can_wh_pack_rto: can_wh_pack_rto ?? false,
      can_wh_pack_units: can_wh_pack_units ?? false,
      can_wh_pack_stockin: can_wh_pack_stockin ?? false,
      can_wh_pack_pick: can_wh_pack_pick ?? false,
      can_wh_pack_columns: can_wh_pack_columns ?? false,
      can_wh_pack_fba: can_wh_pack_fba ?? false,
      can_wh_pack_treatment: can_wh_pack_treatment ?? false,
      can_wh_pack_lifecycle: can_wh_pack_lifecycle ?? false,
      can_wh_pack_map: can_wh_pack_map ?? false,
      can_wh_manage_columns: can_wh_manage_columns ?? false,
      reviewed_at: new Date().toISOString(),
      reviewed_by: user.id,
    })
    .eq('email', email)
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

// GET all users (owner only) — separate endpoint
