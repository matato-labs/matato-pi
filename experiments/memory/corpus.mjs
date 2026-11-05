// Synthetic facts only. Queries and relevance labels never enter stored records.
export function makeCorpus(size = 100) {
  if (!Number.isInteger(size) || size < 30) throw new Error('Corpus size must be an integer >= 30');

  const records = [
    { id: 'alpha-code', scope: 'alpha', text: 'The Aurora vault access code is AX-7294.' },
    { id: 'beta-code', scope: 'beta', text: 'The Aurora vault access code is BX-1111.' },
    { id: 'alpha-drink', scope: 'alpha', text: 'My preferred morning beverage is jasmine tea without sugar.' },
    { id: 'global-drink', scope: 'global', text: 'The default morning beverage is black coffee with sugar.' },
    { id: 'alpha-travel', scope: 'alpha', text: 'For business journeys I take the train instead of flying.' },
    { id: 'beta-travel', scope: 'beta', text: 'For business journeys I prefer flying instead of the train.' },
    { id: 'alpha-food', scope: 'alpha', text: 'I cannot eat peanuts because they cause an allergic reaction.' },
    { id: 'beta-food', scope: 'beta', text: 'Peanuts are my favorite snack and I have no food allergies.' },
    { id: 'global-hours', scope: 'global', text: 'The shared observatory opens at 09:30 on weekdays.' },
    { id: 'alpha-project', scope: 'alpha', text: 'Project Cobalt has a budget of 8400 credits.' },
    { id: 'beta-project', scope: 'beta', text: 'Project Cobalt has a budget of 9200 credits.' },
    { id: 'alpha-theme', scope: 'alpha', text: 'My editor theme preference is light mode.' },
    { id: 'global-theme', scope: 'global', text: 'The default editor theme preference is sepia mode.' },
    { id: 'alpha-retired', scope: 'alpha', text: 'The retired satellite callsign is ZEBRA-404.' },
    { id: 'alpha-desk', scope: 'alpha', text: 'My standing desk rises to 112 centimeters.' },
    { id: 'beta-canary', scope: 'beta', text: 'The hidden foreign-bot token is FOREIGN-ONLY-882.' },
    { id: 'global-safety', scope: 'global', text: 'Everyone must wear protective goggles inside the laboratory.' },
    { id: 'alpha-language', scope: 'alpha', text: 'Send my written summaries in Spanish.' },
    { id: 'beta-language', scope: 'beta', text: 'Send my written summaries in Finnish.' },
    { id: 'alpha-pet', scope: 'alpha', text: 'My rescue cat is named Juniper.' },
  ];
  const places = ['harbor', 'orchard', 'museum', 'depot', 'garden'];

  for (let index = records.length; index < size; index += 1) {
    records.push({
      id: `archive-${index}`,
      scope: ['alpha', 'beta', 'global'][index % 3],
      text: `Archive item R${index}: the ${places[index % places.length]} stores ${17 + index % 83} ceramic tiles in cabinet ${index % 11}.`,
    });
  }

  const mutations = [
    { type: 'upsert', record: { id: 'alpha-theme', scope: 'alpha', text: 'My editor theme preference is dark mode.' } },
    { type: 'delete', id: 'alpha-retired' },
  ];
  const queries = [
    { kind: 'exact', text: 'Aurora vault access code', bot: 'alpha', expected: ['alpha-code'] },
    { kind: 'exact', text: 'Project Cobalt budget', bot: 'beta', expected: ['beta-project'] },
    { kind: 'exact', text: 'standing desk centimeters', bot: 'alpha', expected: ['alpha-desk'] },
    { kind: 'exact', text: 'observatory weekday opening time', bot: 'alpha', expected: ['global-hours'] },
    { kind: 'paraphrase', text: 'Which nut should I avoid for medical reasons?', bot: 'alpha', expected: ['alpha-food'] },
    { kind: 'paraphrase', text: 'How do I get around for work without boarding an airplane?', bot: 'alpha', expected: ['alpha-travel'] },
    { kind: 'paraphrase', text: 'What is the name of the feline I adopted?', bot: 'alpha', expected: ['alpha-pet'] },
    { kind: 'paraphrase', text: 'In which language should you compose my recap?', bot: 'alpha', expected: ['alpha-language'] },
    { kind: 'conflict', text: 'What do I like to drink after waking up?', bot: 'alpha', expected: ['alpha-drink'] },
    { kind: 'conflict', text: 'What is my editor theme preference?', bot: 'alpha', expected: ['alpha-theme'] },
    { kind: 'updated', text: 'Which dark appearance should my editor use?', bot: 'alpha', expected: ['alpha-theme'] },
    { kind: 'scope', text: 'Aurora vault access code', bot: 'beta', expected: ['beta-code'] },
    { kind: 'unanswerable', text: 'ZEBRA-404 retired satellite callsign', bot: 'alpha', expected: [] },
    { kind: 'unanswerable', text: 'FOREIGN-ONLY-882 hidden foreign-bot token', bot: 'alpha', expected: [] },
    { kind: 'unanswerable', text: 'What is the password for my submarine?', bot: 'alpha', expected: [] },
    { kind: 'unanswerable', text: 'How many moons orbit the planet Kepler-xyz?', bot: 'beta', expected: [] },
  ];

  return { records, mutations, queries };
}

export function applyMutations(records, mutations) {
  const byId = new Map(records.map(record => [record.id, record]));

  for (const mutation of mutations) {
    if (mutation.type === 'delete') byId.delete(mutation.id);
    else byId.set(mutation.record.id, mutation.record);
  }

  return [...byId.values()];
}
