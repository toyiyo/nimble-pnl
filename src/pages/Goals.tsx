import { Goal } from 'lucide-react';

import { PageHeader } from '@/components/PageHeader';

import { useRestaurantContext } from '@/contexts/RestaurantContext';

// Placeholder so the /goals route resolves. A later task builds the full page.
export default function Goals() {
  const { selectedRestaurant } = useRestaurantContext();

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-4">
      <PageHeader
        icon={Goal}
        title="Goals"
        restaurantName={selectedRestaurant?.restaurant?.name}
      />
    </div>
  );
}
