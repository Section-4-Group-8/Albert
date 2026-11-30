const locations = [
  {
    id: 'honiara-water',
    type: 'project',
    name: 'Community Water Access',
    place: 'Honiara, Guadalcanal',
    latitude: -9.4456,
    longitude: 159.9729,
    description: 'This example project helps households collect and store rainwater close to home. Local crews install tanks and show families how to maintain them.',
    photo: {
      url: '/assets/water-tank.webp',
      alt: 'A blue water tank stands beside a timber home.',
    },
  },
  {
    id: 'gizo-workshop',
    type: 'business',
    name: 'Gizo Building Workshop',
    place: 'Gizo, Western Province',
    latitude: -8.103,
    longitude: 156.842,
    description: 'This example business gives apprentices paid experience in carpentry, including how to estimate materials and work with local customers.',
    photo: {
      url: '/assets/local-crew.webp',
      alt: 'Crew members work together on an outdoor construction project.',
    },
  },
  {
    id: 'auki-learning',
    type: 'project',
    name: 'Auki Learning Support',
    place: 'Auki, Malaita',
    latitude: -8.767,
    longitude: 160.697,
    description: 'This example project pairs school fee and supply support with local mentoring to help students stay in school.',
    photo: {
      url: '/assets/community.webp',
      alt: 'People pose together for a group photo in the Solomon Islands.',
    },
  },
];

// Replace this provider with a query for published records once AWS is ready.
module.exports = async function getImpactLocations() {
  return { demo: true, locations };
};
