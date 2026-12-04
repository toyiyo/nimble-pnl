import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { AlertTriangle, Mail, Plus, Clock, CheckCircle, XCircle, Trash2, RefreshCw } from 'lucide-react';
import { formatExpiresIn } from '@/lib/invitationUtils';
import type { Role } from '@/lib/permissions/types';
import { ROLE_METADATA, groupRolesForInvite } from '@/lib/permissions/definitions';
import { getInvitableRoles } from '@/lib/permissions/invitations';
import { useRestaurantMembers, findMemberByEmail } from '@/hooks/useRestaurantMembers';
import { useAccountlessEmployees, resolveAccountlessEmployeeHint, resolveDescribedById, combineDescribedByIds } from '@/hooks/useAccountlessEmployees';
import { AccountlessEmployeeHint } from '@/components/invitations/AccountlessEmployeeHint';

interface Invitation {
  id: string;
  email: string;
  role: string;
  status: 'pending' | 'accepted' | 'expired' | 'cancelled';
  createdAt: string;
  expiresAt?: string;
  invitedBy?: string;
  employeeId?: string;
}

interface TeamInvitationsProps {
  restaurantId: string;
  userRole: Role;
}

export function TeamInvitations({ restaurantId, userRole }: TeamInvitationsProps) {
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const invitableRoles = getInvitableRoles(userRole);
  const canManageInvites = invitableRoles.length > 0;

  const [inviteForm, setInviteForm] = useState({
    email: '',
    role: (invitableRoles[0] ?? 'staff') as string,
  });
  const [sending, setSending] = useState(false);
  const [resendingIds, setResendingIds] = useState<Set<string>>(new Set());
  const [showHistory, setShowHistory] = useState(false);
  const [pendingConflict, setPendingConflict] = useState(false);
  const [resendConflictId, setResendConflictId] = useState<string | null>(null);
  const { toast } = useToast();

  const { data: members, isLoading: membersLoading, isError: membersIsError } = useRestaurantMembers(restaurantId);
  // null while loading, on error, or for a non-member — all "proceed normally".
  const existingMember = findMemberByEmail(members, inviteForm.email);
  const blockedPanelId = 'invite-existing-member-warning';

  const { data: accountlessEmployees } = useAccountlessEmployees(restaurantId);
  const accountlessEmployee = resolveAccountlessEmployeeHint(
    existingMember,
    membersLoading,
    membersIsError,
    accountlessEmployees,
    inviteForm.email
  );
  const hintPanelId = 'invite-existing-employee-hint';
  const pendingConflictPanelId = 'invite-pending-conflict-warning';
  // The pending-conflict panel is independent of (and can stack with) the
  // member-block/accountless-hint panel — design doc: "the hint can stack
  // with the pendingConflict panel (they are not mutually exclusive)". So it
  // is appended rather than folded into resolveDescribedById's either/or
  // precedence, which only arbitrates between the block and the hint.
  const activeDescribedById = combineDescribedByIds(
    resolveDescribedById(existingMember, accountlessEmployee, blockedPanelId, hintPanelId),
    pendingConflict ? pendingConflictPanelId : undefined
  );

  useEffect(() => {
    setShowHistory(false);
    fetchInvitations();
  }, [restaurantId]);

  const fetchInvitations = async () => {
    try {
      const { data: invitations, error } = await supabase
        .from('invitations')
        .select('id, email, role, status, created_at, expires_at, invited_by, employee_id')
        .eq('restaurant_id', restaurantId)
        .order('created_at', { ascending: false });

      if (error) throw error;

      const invitedByIds = [...new Set(invitations.map(inv => inv.invited_by))];
      const { data: profiles } = await supabase
        .from('profiles')
        .select('user_id, full_name')
        .in('user_id', invitedByIds);

      const profilesMap = new Map(profiles?.map(p => [p.user_id, p]) || []);

      const formattedInvitations: Invitation[] = invitations.map(inv => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        status: inv.status as 'pending' | 'accepted' | 'expired' | 'cancelled',
        createdAt: inv.created_at,
        expiresAt: inv.expires_at,
        invitedBy: profilesMap.get(inv.invited_by)?.full_name || 'Unknown',
        employeeId: inv.employee_id ?? undefined,
      }));

      setInvitations(formattedInvitations);
    } catch (error: unknown) {
      console.error('Error fetching invitations:', error);
      toast({
        title: "Error",
        description: "Failed to load invitations",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const deleteInvitation = async (invitationId: string, email: string) => {
    try {
      const { error } = await supabase
        .from('invitations')
        .delete()
        .eq('id', invitationId)
        .eq('restaurant_id', restaurantId);

      if (error) throw error;

      toast({
        title: "Success",
        description: `Invitation to ${email} has been cancelled`,
      });

      fetchInvitations();
    } catch (error: unknown) {
      console.error('Error deleting invitation:', error);
      toast({
        title: "Error",
        description: "Failed to cancel invitation",
        variant: "destructive",
      });
    }
  };

  const sendInvitation = async () => {
    // aria-disabled keeps the button focusable, so the handler owns the block.
    if (existingMember) return;

    // Normalize once so whitespace-only input is rejected and the trimmed
    // address is what we conflict-check against and actually send — matching
    // findMemberByEmail, which also trims.
    const normalizedEmail = inviteForm.email.trim();
    if (!normalizedEmail || !inviteForm.role) {
      toast({
        title: "Error",
        description: "Please fill in all fields",
        variant: "destructive",
      });
      return;
    }

    const hasConflict = invitations.some(
      inv => inv.email.toLowerCase() === normalizedEmail.toLowerCase() && inv.status === 'pending'
    );
    if (hasConflict && !pendingConflict) {
      setPendingConflict(true);
      return;
    }
    setPendingConflict(false);

    setSending(true);
    try {
      const body: Record<string, unknown> = {
        restaurantId,
        email: normalizedEmail,
        role: inviteForm.role,
      };
      if (accountlessEmployee) body.employeeId = accountlessEmployee.id;

      const { data, error } = await supabase.functions.invoke('send-team-invitation', {
        body,
      });

      if (error) throw error;

      toast({
        title: "Success",
        description: `Invitation sent to ${normalizedEmail}`,
      });

      setInviteForm({ email: '', role: invitableRoles[0] ?? 'staff' });
      setIsDialogOpen(false);
      fetchInvitations();
    } catch (error: unknown) {
      toast({
        title: "Error",
        description: "Failed to send invitation",
        variant: "destructive",
      });
    } finally {
      setSending(false);
    }
  };

  const resendInvitation = async (invitation: Invitation, confirmed = false) => {
    const hasPendingConflict = invitations.some(
      inv => inv.email.toLowerCase() === invitation.email.toLowerCase() && inv.status === 'pending'
    );
    if (hasPendingConflict && !confirmed) {
      setResendConflictId(invitation.id);
      return;
    }
    setResendConflictId(null);
    setResendingIds(prev => new Set(prev).add(invitation.id));
    try {
      const body: Record<string, unknown> = { restaurantId, email: invitation.email, role: invitation.role };
      if (invitation.employeeId) body.employeeId = invitation.employeeId;
      const { error } = await supabase.functions.invoke('send-team-invitation', { body });
      if (error) throw error;
      toast({ title: 'Invitation resent', description: `New invite sent to ${invitation.email}` });
      fetchInvitations();
    } catch (err) {
      console.error('Error resending invitation:', err);
      toast({ title: 'Error', description: 'Failed to resend invitation', variant: 'destructive' });
    } finally {
      setResendingIds(prev => { const s = new Set(prev); s.delete(invitation.id); return s; });
    }
  };

  const statusIcons = {
    pending: <Clock className="h-4 w-4 text-muted-foreground" />,
    accepted: <CheckCircle className="h-4 w-4 text-primary" />,
    expired: <XCircle className="h-4 w-4 text-destructive" />,
    cancelled: null,
  };

  const statusColors = {
    pending: "secondary",
    accepted: "default",
    expired: "destructive",
    cancelled: "outline",
  } as const;

  const activeInvitations = invitations.filter(
    inv => inv.status === 'pending' || inv.status === 'expired'
  );
  const historyInvitations = invitations.filter(
    inv => inv.status === 'accepted' || inv.status === 'cancelled'
  );
  const visibleInvitations = showHistory ? invitations : activeInvitations;

  const roleGroups = groupRolesForInvite(invitableRoles);
  // A lone heading over a one-item list is noise — operations_manager can
  // invite only 'staff'.
  const showGroupLabels = roleGroups.length > 1;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <CardTitle className="text-lg md:text-xl">Team Invitations</CardTitle>
            <CardDescription className="text-sm">
              Send invitations to new team members
            </CardDescription>
          </div>
          
          {canManageInvites && (
            <Dialog open={isDialogOpen} onOpenChange={(open) => {
              setIsDialogOpen(open);
              if (!open) {
                setPendingConflict(false);
                setInviteForm({ email: '', role: invitableRoles[0] ?? 'staff' });
              }
            }}>
              <DialogTrigger asChild>
                <Button className="flex items-center gap-2 w-full sm:w-auto" size="sm">
                  <Plus className="h-4 w-4" />
                  <span className="sm:inline">Send Invitation</span>
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-md max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
                <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
                      <Mail className="h-5 w-5 text-foreground" />
                    </div>
                    <div>
                      <DialogTitle className="text-[17px] font-semibold text-foreground">Invite Team Member</DialogTitle>
                      <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                        Send an invitation to join your restaurant team
                      </DialogDescription>
                    </div>
                  </div>
                </DialogHeader>

                <div className="px-6 py-5 space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="email" className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Email Address</Label>
                    <Input
                      id="email"
                      type="email"
                      placeholder="Enter email address"
                      value={inviteForm.email}
                      aria-describedby={activeDescribedById}
                      className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                      onChange={(e) => {
                        setPendingConflict(false);
                        setInviteForm({ ...inviteForm, email: e.target.value });
                      }}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="role" className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Role</Label>
                    <Select
                      value={inviteForm.role}
                      onValueChange={(value) => setInviteForm({ ...inviteForm, role: value })}
                    >
                      <SelectTrigger id="role" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                        {/*
                          SelectValue MUST have children. ui/select.tsx wraps a
                          SelectItem's entire children in ItemText, and a childless
                          SelectValue makes Radix portal that whole subtree into the
                          trigger — which would render the label and the description
                          mashed into one line-clamped row.
                        */}
                        <SelectValue>
                          {ROLE_METADATA[inviteForm.role as Role]?.label ?? 'Select a role'}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {roleGroups.map(({ group, label, roles }) => (
                          <SelectGroup key={group}>
                            {showGroupLabels && (
                              <SelectLabel className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                                {label}
                              </SelectLabel>
                            )}
                            {roles.map((r) => (
                              <SelectItem key={r} value={r}>
                                <span className="text-[14px] text-foreground">{ROLE_METADATA[r].label}</span>
                                <span className="block text-[12px] text-muted-foreground">
                                  {ROLE_METADATA[r].description}
                                </span>
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {pendingConflict && (
                    <div
                      id={pendingConflictPanelId}
                      role="status"
                      aria-live="polite"
                      className="flex items-start gap-2 p-3 rounded-lg bg-warning/10 border border-warning/20 text-[13px]"
                    >
                      <Clock className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                      <p className="text-foreground">
                        A pending invite for <strong>{inviteForm.email}</strong> already exists. Sending a new one will cancel the old link.
                      </p>
                    </div>
                  )}

                  {existingMember && (
                    <div
                      id={blockedPanelId}
                      role="status"
                      aria-live="polite"
                      className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[13px]"
                    >
                      <AlertTriangle className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                      <p className="text-foreground">
                        <strong>{existingMember.fullName ?? existingMember.email}</strong> is already
                        on your team as {ROLE_METADATA[existingMember.role]?.label ?? existingMember.role}.
                        Sending another invitation will not change their access — accepting it does
                        nothing. To change what they can see, use the role dropdown in{' '}
                        <strong>Team Members</strong>.
                      </p>
                    </div>
                  )}

                  {accountlessEmployee && (
                    <AccountlessEmployeeHint
                      id={hintPanelId}
                      employeeName={accountlessEmployee.name}
                      roleLabel={ROLE_METADATA[inviteForm.role as Role]?.label ?? inviteForm.role}
                    />
                  )}
                </div>

                <DialogFooter className="px-6 py-4 border-t border-border/40">
                  <Button variant="outline" className="h-9 px-4 rounded-lg text-[13px] font-medium" onClick={() => { setIsDialogOpen(false); setPendingConflict(false); setInviteForm({ email: '', role: invitableRoles[0] ?? 'staff' }); }}>
                    Cancel
                  </Button>
                  <Button
                    onClick={sendInvitation}
                    disabled={sending}
                    aria-disabled={existingMember ? true : undefined}
                    className="h-9 px-4 rounded-lg text-[13px] font-medium bg-foreground text-background hover:bg-foreground/90 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
                  >
                    {sending ? 'Sending...' : pendingConflict ? 'Yes, resend anyway' : 'Send Invitation'}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </div>
      </CardHeader>
      
      <CardContent>
        {loading ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <div key={i} className="flex items-center gap-3 p-4 border border-border/40 rounded-xl">
                <Skeleton className="h-5 w-5 rounded" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-56" />
                </div>
                <Skeleton className="h-6 w-16 rounded-full" />
              </div>
            ))}
          </div>
        ) : invitations.length > 0 ? (
          <div className="space-y-3 md:space-y-4">
            {visibleInvitations.map((invitation) => (
              <div key={invitation.id} className="border border-border/40 rounded-xl hover:border-border transition-colors">
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3 md:p-4">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <Mail className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm md:text-base truncate">{invitation.email}</p>
                      <div className="text-xs md:text-sm text-muted-foreground space-y-1">
                        <p className="truncate">
                          Invited as <span className="capitalize font-medium">{invitation.role}</span> by {invitation.invitedBy}
                        </p>
                        <p>
                          {invitation.expiresAt && (invitation.status === 'pending' || invitation.status === 'expired')
                            ? formatExpiresIn(invitation.expiresAt)
                            : new Date(invitation.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-3">
                    <Badge variant={statusColors[invitation.status]} className="flex items-center gap-1 text-xs">
                      {statusIcons[invitation.status]}
                      <span className="capitalize">{invitation.status}</span>
                    </Badge>

                    {canManageInvites && invitation.status === 'pending' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => deleteInvitation(invitation.id, invitation.email)}
                        className="text-destructive hover:text-destructive hover:bg-destructive/10 p-2"
                        aria-label={`Cancel invitation for ${invitation.email}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                    {canManageInvites && invitation.status === 'expired' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => resendConflictId === invitation.id
                          ? resendInvitation(invitation, true)
                          : resendInvitation(invitation)
                        }
                        disabled={resendingIds.has(invitation.id)}
                        aria-busy={resendingIds.has(invitation.id)}
                        aria-label={
                          resendingIds.has(invitation.id)
                            ? `Sending invitation to ${invitation.email}`
                            : resendConflictId === invitation.id
                              ? `Confirm resend to ${invitation.email}, cancelling existing pending invite`
                              : `Resend invitation to ${invitation.email}`
                        }
                        className={
                          resendConflictId === invitation.id
                            ? 'text-amber-600 hover:text-amber-600 hover:bg-amber-500/10 p-2'
                            : 'text-primary hover:text-primary hover:bg-primary/10 p-2'
                        }
                      >
                        <RefreshCw className={`h-4 w-4 ${resendingIds.has(invitation.id) ? 'animate-spin' : ''}`} />
                      </Button>
                    )}
                  </div>
                </div>
                {resendConflictId === invitation.id && (
                  <div className="px-3 pb-3 md:px-4">
                    <p className="text-[11px] text-amber-600">
                      A pending invite for this email already exists. Click again to cancel it and resend.
                    </p>
                  </div>
                )}
              </div>
            ))}
            {visibleInvitations.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-2">
                All invitations are in history.
              </p>
            )}
            {historyInvitations.length > 0 && (
              <button
                type="button"
                aria-expanded={showHistory}
                onClick={() => setShowHistory(prev => !prev)}
                className="w-full text-center text-xs text-muted-foreground hover:text-foreground py-2 transition-colors"
              >
                {showHistory
                  ? 'Hide history'
                  : `Show history (${historyInvitations.length})`}
              </button>
            )}
          </div>
        ) : (
          <div className="text-center py-6 md:py-8">
            <Mail className="h-10 w-10 md:h-12 md:w-12 text-muted-foreground mx-auto mb-3 md:mb-4" />
            <p className="text-sm md:text-base text-muted-foreground mb-3 md:mb-4">No invitations sent yet</p>
            {canManageInvites && (
              <Button onClick={() => setIsDialogOpen(true)} className="flex items-center gap-2 mx-auto" size="sm">
                <Plus className="h-4 w-4" />
                Send Your First Invitation
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}