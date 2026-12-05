import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import type { PostgrestError } from '@supabase/supabase-js';

type EntityResult<T> = PromiseLike<{ data: T; error: PostgrestError | null }>;
type EntityUpdate<T> = Partial<T> & { id: string };

// The table name is a runtime string. The typed client accepts only the
// table names that it knows, so these hooks use this local shape.
interface EntityTableClient<T> {
  from: (table: string) => {
    insert: (values: Partial<T>) => { select: () => { single: () => EntityResult<T> } };
    update: (values: Omit<EntityUpdate<T>, 'id'>) => {
      eq: (column: 'id', value: string) => { select: () => { single: () => EntityResult<T> } };
    };
    delete: () => {
      eq: (column: 'id', value: string) => PromiseLike<{ error: PostgrestError | null }>;
    };
  };
}

interface CRUDHookConfig<T> {
  tableName: string;
  queryKey: string;
  entityName: string;
  getRestaurantId: (data: T) => string;
  /**
   * Optional error-toast override. Return null to keep the default
   * title and the raw message (e.g. map a database trigger message to
   * friendly copy).
   */
  formatError?: (error: Error) => { title: string; description: string } | null;
}

export function useCreateEntity<T>(config: CRUDHookConfig<T>) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (entity: Partial<T>) => {
      const { data, error } = await (supabase as unknown as EntityTableClient<T>)
        .from(config.tableName)
        .insert(entity)
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      const restaurantId = config.getRestaurantId(data);
      queryClient.invalidateQueries({ queryKey: [config.queryKey, restaurantId] });
      toast({
        title: `${config.entityName} created`,
        description: `The ${config.entityName.toLowerCase()} has been created successfully.`,
      });
    },
    onError: (error: Error) => {
      const formatted = config.formatError?.(error) ?? null;
      toast({
        title: formatted?.title ?? `Error creating ${config.entityName.toLowerCase()}`,
        description: formatted?.description ?? error.message,
        variant: 'destructive',
      });
    },
  });
}

export function useUpdateEntity<T>(config: CRUDHookConfig<T>) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (updates: EntityUpdate<T>) => {
      const { id, ...rest } = updates;
      const { data, error } = await (supabase as unknown as EntityTableClient<T>)
        .from(config.tableName)
        .update(rest)
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      const restaurantId = config.getRestaurantId(data);
      queryClient.invalidateQueries({ queryKey: [config.queryKey, restaurantId] });
      toast({
        title: `${config.entityName} updated`,
        description: `The ${config.entityName.toLowerCase()} has been updated successfully.`,
      });
    },
    onError: (error: Error) => {
      const formatted = config.formatError?.(error) ?? null;
      toast({
        title: formatted?.title ?? `Error updating ${config.entityName.toLowerCase()}`,
        description: formatted?.description ?? error.message,
        variant: 'destructive',
      });
    },
  });
}

export function useDeleteEntity<T>(config: CRUDHookConfig<T>) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ id, restaurantId }: { id: string; restaurantId: string }) => {
      const { error } = await (supabase as unknown as EntityTableClient<T>)
        .from(config.tableName)
        .delete()
        .eq('id', id);

      if (error) throw error;
      return { id, restaurantId };
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: [config.queryKey, data.restaurantId] });
      toast({
        title: `${config.entityName} deleted`,
        description: `The ${config.entityName.toLowerCase()} has been removed.`,
      });
    },
    onError: (error: Error) => {
      const formatted = config.formatError?.(error) ?? null;
      toast({
        title: formatted?.title ?? `Error deleting ${config.entityName.toLowerCase()}`,
        description: formatted?.description ?? error.message,
        variant: 'destructive',
      });
    },
  });
}
