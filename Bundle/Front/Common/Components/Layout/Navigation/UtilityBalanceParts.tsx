import * as React from 'react';
import {Wallet} from 'lucide-react';

interface Props {
    amount: string;
    current?: boolean;
}

/** Visual content of the balance link. */
export function UtilityBalanceParts({amount, current}: Props) {
    return (
        <>
            <Wallet size={16} className="util-balance-icon" data-current={current ? 'true' : undefined} aria-hidden="true" />
            <span className="util-balance-amount">{amount}</span>
            <span className="util-balance-currency" aria-hidden="true">₽</span>
        </>
    );
}
