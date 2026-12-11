//! Kiriman — scheduled family remittance vault on Soroban.
//!
//! A sender (e.g. a migrant worker or a truck driver on the road) locks the
//! full amount upfront. The contract releases a fixed tranche to the
//! recipient every period; the recipient claims released tranches whenever
//! they want. The sender can cancel at any time and get back only the
//! tranches that have not been released yet — money already released stays
//! claimable by the family, no matter what.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env,
};

#[derive(Clone)]
#[contracttype]
pub struct Schedule {
    pub sender: Address,
    pub recipient: Address,
    pub token: Address,
    pub amount_per_period: i128,
    pub period_secs: u64,
    pub periods: u32,
    pub start_time: u64,
    pub claimed_periods: u32,
    pub cancelled: bool,
}

#[contracttype]
enum DataKey {
    NextId,
    Schedule(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    InvalidAmount = 2,
    InvalidPeriod = 3,
    NothingToClaim = 4,
    AlreadyCancelled = 5,
    SameParty = 6,
}

const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND: u32 = 200_000;

#[contract]
pub struct Kiriman;

#[contractimpl]
impl Kiriman {
    /// Create a remittance schedule and fund it fully upfront.
    /// `start_time` of 0 means "now". Returns the schedule id.
    pub fn create(
        env: Env,
        sender: Address,
        recipient: Address,
        token: Address,
        amount_per_period: i128,
        period_secs: u64,
        periods: u32,
        start_time: u64,
    ) -> Result<u64, Error> {
        sender.require_auth();
        if sender == recipient {
            return Err(Error::SameParty);
        }
        if amount_per_period <= 0 {
            return Err(Error::InvalidAmount);
        }
        if period_secs == 0 || periods == 0 {
            return Err(Error::InvalidPeriod);
        }
        let total = amount_per_period
            .checked_mul(periods as i128)
            .ok_or(Error::InvalidAmount)?;

        // Pull the full amount into the vault now, so the family never
        // depends on the sender remembering (or being able) to send later.
        token::Client::new(&env, &token).transfer(
            &sender,
            &env.current_contract_address(),
            &total,
        );

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        let start = if start_time == 0 {
            env.ledger().timestamp()
        } else {
            start_time
        };
        let schedule = Schedule {
            sender: sender.clone(),
            recipient: recipient.clone(),
            token,
            amount_per_period,
            period_secs,
            periods,
            start_time: start,
            claimed_periods: 0,
            cancelled: false,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Schedule(id), &schedule);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Schedule(id), TTL_THRESHOLD, TTL_EXTEND);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));

        env.events()
            .publish((symbol_short!("created"), id), (sender, recipient, total));
        Ok(id)
    }

    /// Periods whose release time has passed (capped at total periods).
    fn released_periods(env: &Env, s: &Schedule) -> u32 {
        let now = env.ledger().timestamp();
        if now < s.start_time {
            return 0;
        }
        let elapsed = (now - s.start_time) / s.period_secs + 1;
        core::cmp::min(elapsed, s.periods as u64) as u32
    }

    /// Amount the recipient can claim right now.
    pub fn claimable(env: Env, id: u64) -> Result<i128, Error> {
        let s = Self::load(&env, id)?;
        let released = Self::released_periods(&env, &s);
        let unclaimed = released.saturating_sub(s.claimed_periods);
        Ok(unclaimed as i128 * s.amount_per_period)
    }

    /// Recipient claims every tranche released so far.
    pub fn claim(env: Env, id: u64) -> Result<i128, Error> {
        let mut s = Self::load(&env, id)?;
        s.recipient.require_auth();
        let released = Self::released_periods(&env, &s);
        let unclaimed = released.saturating_sub(s.claimed_periods);
        if unclaimed == 0 {
            return Err(Error::NothingToClaim);
        }
        let amount = unclaimed as i128 * s.amount_per_period;
        s.claimed_periods = released;
        Self::save(&env, id, &s);
        token::Client::new(&env, &s.token).transfer(
            &env.current_contract_address(),
            &s.recipient,
            &amount,
        );
        env.events()
            .publish((symbol_short!("claimed"), id), (s.recipient.clone(), amount));
        Ok(amount)
    }

    /// Sender cancels: unreleased tranches are refunded, released but
    /// unclaimed tranches stay claimable by the recipient forever.
    pub fn cancel(env: Env, id: u64) -> Result<i128, Error> {
        let mut s = Self::load(&env, id)?;
        s.sender.require_auth();
        if s.cancelled {
            return Err(Error::AlreadyCancelled);
        }
        let released = Self::released_periods(&env, &s);
        let unreleased = s.periods - released;
        let refund = unreleased as i128 * s.amount_per_period;
        // Freeze the schedule at the currently released count.
        s.periods = released;
        s.cancelled = true;
        Self::save(&env, id, &s);
        if refund > 0 {
            token::Client::new(&env, &s.token).transfer(
                &env.current_contract_address(),
                &s.sender,
                &refund,
            );
        }
        env.events()
            .publish((symbol_short!("cancelled"), id), (s.sender.clone(), refund));
        Ok(refund)
    }

    pub fn get_schedule(env: Env, id: u64) -> Result<Schedule, Error> {
        Self::load(&env, id)
    }

    pub fn next_id(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextId).unwrap_or(0)
    }

    fn load(env: &Env, id: u64) -> Result<Schedule, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Schedule(id))
            .ok_or(Error::NotFound)
    }

    fn save(env: &Env, id: u64, s: &Schedule) {
        env.storage().persistent().set(&DataKey::Schedule(id), s);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Schedule(id), TTL_THRESHOLD, TTL_EXTEND);
    }
}

#[cfg(test)]
mod test;
