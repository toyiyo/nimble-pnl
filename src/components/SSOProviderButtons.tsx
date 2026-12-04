import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useState } from 'react';
import { signInWithOAuthNative } from '@/utils/nativeRedirect';
import { postAuthRedirectPath } from '@/lib/oauthReturnPath';

interface SSOProviderButtonsProps {
  onSuccess?: () => void;
}

export const SSOProviderButtons = ({ onSuccess }: SSOProviderButtonsProps) => {
  const [loading, setLoading] = useState<string | null>(null);
  const { toast } = useToast();

  const handleOAuthSignIn = async (provider: 'google' | 'github' | 'azure' | 'linkedin_oidc') => {
    setLoading(provider);
    try {
      const { error } = await signInWithOAuthNative(provider, postAuthRedirectPath());

      if (error) {
        throw error;
      }

      toast({
        title: "Redirecting...",
        description: `Signing in with ${provider}`,
      });

      onSuccess?.();
    } catch (error: unknown) {
      toast({
        title: "Error",
        description: (error as Error).message,
        variant: "destructive",
      });
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="text-center text-sm text-muted-foreground mb-4">
        Or sign in with your organization's SSO provider:
      </div>
      
      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => handleOAuthSignIn('google')}
        disabled={loading === 'google'}
      >
        {loading === 'google' ? 'Redirecting...' : 'Continue with Google'}
      </Button>
    </div>
  );
};