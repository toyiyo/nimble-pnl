// The conditions of a new categorization rule from a tool call.

type Source = 'bank' | 'pos' | 'both';

const SCOPE = { bank: 'bank_transactions', pos: 'pos_sales', both: 'both' } as const;

/**
 * A bank line has a description and a sale has an item name. The matcher for
 * sales reads only the item name: a rule with no item name takes each sale.
 */
export function ruleConditions(source: Source, matchType: string, pattern: string) {
  return {
    applies_to: SCOPE[source],
    ...(source !== 'pos' && { description_pattern: pattern, description_match_type: matchType }),
    ...(source !== 'bank' && { item_name_pattern: pattern, item_name_match_type: matchType }),
  };
}
